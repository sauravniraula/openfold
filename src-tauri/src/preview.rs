//! `preview://` serves untrusted HTML documents and the assets beside them.

use percent_encoding::percent_decode_str;
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use tauri::http::{Request, Response, StatusCode};

/// Scripts run, but in an opaque origin: no app access and no reading of sibling files.
const SANDBOX: &str = "sandbox allow-scripts allow-popups allow-forms";

/// Largest file sent in one piece, and largest piece of a file sent for a range request.
const MAX_WHOLE: u64 = 200 * 1024 * 1024;
const MAX_CHUNK: u64 = 8 * 1024 * 1024;

/// Opens external links through the app. Links to sibling files would replace the preview with an
/// error, so they do nothing. Escape is passed on, because the focused page would swallow it.
/// The element removes itself to leave the document's structure alone.
const LINK_SCRIPT: &str = "<script>addEventListener('click',e=>{const a=e.target.closest&&e.target.closest('a[href],area[href]');if(!a||e.defaultPrevented||typeof a.href!=='string')return;const own=a.protocol===location.protocol&&a.host===location.host;if(!own&&/^(https?|mailto):/i.test(a.href)){e.preventDefault();parent.postMessage({canvasOpen:a.href},'*')}else if(own&&a.href.split('#')[0]!==document.URL.split('#')[0])e.preventDefault()});addEventListener('keydown',e=>{if(e.key==='Escape'&&!e.defaultPrevented)parent.postMessage('canvas:escape','*')});document.currentScript.remove()</script>";

/// Where the app's own page runs: macOS and Linux, Windows, and the development server.
const APP_ORIGINS: &[&str] = &[
    "tauri://localhost",
    "http://tauri.localhost",
    "https://tauri.localhost",
    #[cfg(debug_assertions)]
    "http://localhost:5317",
];

struct Entry {
    html: String,
    dir: Option<PathBuf>,
}

#[derive(Default)]
pub struct Previews(Mutex<HashMap<String, Entry>>);

impl Previews {
    /// Registers a document and returns the URL that shows it.
    pub fn set(&self, id: &str, html: String, file: Option<&Path>) -> Result<String, String> {
        let valid = !id.is_empty() && id.len() <= 80 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-');
        if !valid {
            return Err("Invalid preview id".into());
        }
        let dir = file.and_then(Path::parent).map(Path::to_path_buf);
        self.0.lock().unwrap().insert(id.to_owned(), Entry { html, dir });
        let base = if cfg!(windows) { "http://preview.localhost" } else { "preview://localhost" };
        Ok(format!("{base}/{id}/"))
    }

    pub fn remove(&self, id: &str) {
        self.0.lock().unwrap().remove(id);
    }

    pub fn respond(&self, req: &Request<Vec<u8>>) -> Response<Vec<u8>> {
        let header = |name: &str| req.headers().get(name).and_then(|v| v.to_str().ok());
        self.serve(req.uri().path(), header("range"), header("origin")).unwrap_or_else(|| reply("text/plain").status(StatusCode::NOT_FOUND).body(b"Not found".to_vec()).unwrap())
    }

    fn serve(&self, path: &str, range: Option<&str>, origin: Option<&str>) -> Option<Response<Vec<u8>>> {
        let (id, rest) = path.strip_prefix('/')?.split_once('/')?;
        let dir = {
            let map = self.0.lock().unwrap();
            let entry = map.get(id)?;
            if rest.is_empty() {
                return reply("text/html; charset=utf-8").body(with_link_script(&entry.html).into_bytes()).ok();
            }
            entry.dir.clone()?
        };
        let (path, mime) = resolve(&dir, rest)?;
        send(&path, mime, range, origin)
    }
}

/// Every response is sandboxed, so an SVG opened as a page has no more rights than the document.
fn reply(mime: &str) -> tauri::http::response::Builder {
    Response::builder()
        .header("content-type", mime)
        .header("content-security-policy", SANDBOX)
        .header("cache-control", "no-store")
        .header("x-content-type-options", "nosniff")
}

/// Finds an asset: only known types, and only inside the document's own folder after symlinks.
fn resolve(dir: &Path, encoded: &str) -> Option<(PathBuf, &'static str)> {
    let name = percent_decode_str(encoded).decode_utf8().ok()?;
    // Checked before touching the disk: on Windows even looking up `\\host\share` signs in to that
    // host, and `:` reaches drives and alternate streams.
    if name.contains('\0') || (cfg!(windows) && name.contains(['\\', ':'])) {
        return None;
    }
    let name = Path::new(name.as_ref());
    if !name.components().all(|c| matches!(c, Component::Normal(_))) {
        return None;
    }
    mime_of(name)?;
    let root = fs::canonicalize(dir).ok()?;
    let file = fs::canonicalize(root.join(name)).ok()?;
    // The type comes from the real file, so `a.css` linking to `notes.txt` does not expose it.
    let mime = mime_of(&file)?;
    (file.starts_with(&root) && file.is_file()).then_some((file, mime))
}

fn send(path: &Path, mime: &str, range: Option<&str>, origin: Option<&str>) -> Option<Response<Vec<u8>>> {
    let mut file = File::open(path).ok()?;
    let len = file.metadata().ok()?.len();
    let mut res = reply(mime).header("accept-ranges", "bytes");
    if matches!(mime, "text/css" | "text/javascript") || mime.starts_with("font/") {
        // Fonts and module scripts always load with CORS, also from the opaque origin.
        res = res.header("access-control-allow-origin", "*");
    } else if mime.starts_with("image/") {
        // Only the app may read pixels; a document must not read the images beside it.
        res = res.header("vary", "Origin");
        if let Some(app) = origin.filter(|o| APP_ORIGINS.contains(o)) {
            res = res.header("access-control-allow-origin", app);
        }
    }
    let (start, size) = match range.and_then(|r| parse_range(r, len)) {
        Some(Ok((start, end))) => {
            // A shorter piece than asked for is allowed; the player requests the rest.
            let end = end.min(start + MAX_CHUNK - 1);
            res = res.status(StatusCode::PARTIAL_CONTENT).header("content-range", format!("bytes {start}-{end}/{len}"));
            (start, end - start + 1)
        }
        Some(Err(())) => return res.status(StatusCode::RANGE_NOT_SATISFIABLE).header("content-range", format!("bytes */{len}")).body(vec![]).ok(),
        None if len > MAX_WHOLE => return res.status(StatusCode::PAYLOAD_TOO_LARGE).body(vec![]).ok(),
        None => (0, len),
    };
    file.seek(SeekFrom::Start(start)).ok()?;
    let mut body = Vec::with_capacity(size as usize);
    file.take(size).read_to_end(&mut body).ok()?;
    res.body(body).ok()
}

/// Inclusive byte positions for a single range. `None` means the header is to be ignored, and
/// `Err` that nothing in the file matches it (RFC 9110, section 14).
fn parse_range(header: &str, len: u64) -> Option<Result<(u64, u64), ()>> {
    let (first, last) = header.trim().strip_prefix("bytes=")?.split_once('-')?;
    let (first, last) = (first.trim(), last.trim());
    if first.is_empty() {
        let suffix: u64 = last.parse().ok()?;
        return Some(if suffix == 0 || len == 0 { Err(()) } else { Ok((len.saturating_sub(suffix), len - 1)) });
    }
    let start: u64 = first.parse().ok()?;
    let end: u64 = if last.is_empty() { u64::MAX } else { last.parse().ok()? };
    if end < start {
        return None;
    }
    Some(if start >= len { Err(()) } else { Ok((start, end.min(len - 1))) })
}

/// The script goes first: at the end, an unclosed tag, comment or script would swallow it.
/// It has to follow the doctype, though, or the page would fall into quirks mode.
fn with_link_script(html: &str) -> String {
    let at = after_doctype(html).unwrap_or(0);
    format!("{}{LINK_SCRIPT}{}", &html[..at], &html[at..])
}

/// Offset just past the doctype, skipping what the HTML parser allows before it.
fn after_doctype(html: &str) -> Option<usize> {
    let mut at = 0;
    loop {
        let rest = &html[at..];
        let trimmed = rest.trim_start_matches(['\u{feff}', ' ', '\t', '\n', '\r', '\x0c']);
        at += rest.len() - trimmed.len();
        if let Some(comment) = trimmed.strip_prefix("<!--") {
            // `<!-->` and `<!--->` are complete comments.
            let end = if comment.starts_with('>') {
                1
            } else if comment.starts_with("->") {
                2
            } else {
                [("-->", 3), ("--!>", 4)].iter().filter_map(|(s, n)| comment.find(s).map(|i| i + n)).min()?
            };
            at += 4 + end;
        } else if trimmed.starts_with("<!") || trimmed.starts_with("<?") {
            let end = at + trimmed.find('>')? + 1;
            if trimmed.get(..9).is_some_and(|s| s.eq_ignore_ascii_case("<!doctype")) {
                return Some(end);
            }
            at = end;
        } else {
            return None;
        }
    }
}

pub fn mime_of(path: &Path) -> Option<&'static str> {
    Some(match path.extension()?.to_str()?.to_lowercase().as_str() {
        "css" => "text/css",
        "js" | "mjs" => "text/javascript",
        "json" => "application/json",
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "ico" => "image/x-icon",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        "ttf" => "font/ttf",
        "otf" => "font/otf",
        "mp4" | "m4v" => "video/mp4",
        "mov" => "video/quicktime",
        "webm" => "video/webm",
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ask(p: &Previews, path: &str, range: Option<&str>) -> Response<Vec<u8>> {
        let mut req = Request::builder().uri(format!("preview://localhost{path}"));
        if let Some(r) = range {
            req = req.header("Range", r);
        }
        p.respond(&req.body(vec![]).unwrap())
    }

    fn get(p: &Previews, path: &str) -> (u16, String) {
        let res = ask(p, path, None);
        (res.status().as_u16(), String::from_utf8_lossy(res.body()).into_owned())
    }

    #[test]
    fn serves_only_the_document_folder() {
        let dir = tempfile::tempdir().unwrap();
        let docs = dir.path().join("docs");
        fs::create_dir_all(docs.join("img")).unwrap();
        fs::create_dir(docs.join("folder.css")).unwrap();
        fs::write(docs.join("my style.css"), "h1{}").unwrap();
        fs::write(docs.join("img/ü%41.css"), "p{}").unwrap();
        fs::write(docs.join("notes.txt"), "private").unwrap();
        fs::write(dir.path().join("secret.css"), "secret").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            symlink(dir.path().join("secret.css"), docs.join("link.css")).unwrap();
            symlink(docs.join("notes.txt"), docs.join("notes.css")).unwrap();
            symlink(dir.path(), docs.join("up")).unwrap();
            symlink(docs.join("my style.css"), docs.join("alias.css")).unwrap();
        }

        let p = Previews::default();
        p.set("a", "<h1>A</h1>".into(), Some(&docs.join("page.html"))).unwrap();
        p.set("b", "<h1>B</h1>".into(), None).unwrap();
        assert!(get(&p, "/a/").1.ends_with("<h1>A</h1>"));
        assert_eq!(get(&p, "/a/my%20style.css"), (200, "h1{}".into()));
        assert_eq!(get(&p, "/a/my%20style.css?v=2"), (200, "h1{}".into()));
        assert_eq!(get(&p, "/a/img/%C3%BC%2541.css"), (200, "p{}".into()));
        #[cfg(unix)]
        assert_eq!(get(&p, "/a/alias.css"), (200, "h1{}".into()));

        let absolute = format!("/a/{}", dir.path().join("secret.css").display()).replace('\\', "/");
        for path in [
            "/a/..%2Fsecret.css", "/a/%2e%2e/secret.css", "/a/../secret.css", "/a/img/..%2f..%2fsecret.css", "/a/img%2F..%2F..%2Fsecret.css",
            "/a/%252e%252e%252fsecret.css", "/a/..%5Csecret.css", "/a/%c0%ae%c0%ae/secret.css", "/a/%ff.css",
            &absolute, &absolute.replace("/a//", "/a/%2F"), "/a/up/secret.css", "/a/link.css", "/a/notes.css", "/a/notes.txt", "/a/x%00.css",
            "/a/my%20style.css%00.png", "/a/folder.css", "/a/.", "/a/page.html", "/b/my%20style.css", "/c/", "/a", "/", "//a/",
        ] {
            assert_eq!(get(&p, path).0, 404, "{path}");
        }
        p.remove("a");
        assert_eq!(get(&p, "/a/").0, 404);
    }

    #[test]
    fn sandboxes_every_response_and_rejects_bad_ids() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("x.svg"), "<svg/>").unwrap();
        let p = Previews::default();
        p.set("a", String::new(), Some(&dir.path().join("a.html"))).unwrap();
        for path in ["/a/", "/a/x.svg", "/a/missing.css"] {
            let res = ask(&p, path, None);
            let csp = res.headers()["content-security-policy"].to_str().unwrap();
            assert!(csp.starts_with("sandbox") && !csp.contains("allow-same-origin"), "{path}");
        }
        for id in ["", "../x", "a/b", "a b", "ü", &"x".repeat(81)] {
            assert!(p.set(id, String::new(), None).is_err(), "{id}");
        }
    }

    #[test]
    fn lets_only_the_app_read_images() {
        let dir = tempfile::tempdir().unwrap();
        for name in ["a.png", "a.svg", "a.css", "a.mjs", "a.woff2", "a.json", "a.mp4"] {
            fs::write(dir.path().join(name), "x").unwrap();
        }
        let p = Previews::default();
        p.set("a", String::new(), Some(&dir.path().join("a.html"))).unwrap();
        let allowed = |path: &str, origin: Option<&str>| {
            let mut req = Request::builder().uri(format!("preview://localhost/a/{path}"));
            if let Some(o) = origin {
                req = req.header("Origin", o);
            }
            let res = p.respond(&req.body(vec![]).unwrap());
            assert_eq!(res.headers().contains_key("vary"), path.ends_with("png") || path.ends_with("svg"), "{path}");
            res.headers().get("access-control-allow-origin").map(|v| v.to_str().unwrap().to_owned())
        };
        for image in ["a.png", "a.svg"] {
            for app in ["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost", "http://localhost:5317"] {
                assert_eq!(allowed(image, Some(app)).as_deref(), Some(app));
            }
            for other in [None, Some("null"), Some("preview://localhost"), Some("https://example.com"), Some("tauri://localhost.example.com"), Some("*")] {
                assert_eq!(allowed(image, other), None, "{image} {other:?}");
            }
        }
        for code in ["a.css", "a.mjs", "a.woff2"] {
            assert_eq!(allowed(code, Some("null")).as_deref(), Some("*"), "{code}");
        }
        for private in ["", "a.json", "a.mp4", "missing.png2"] {
            assert_eq!(allowed(private, Some("null")), None, "{private}");
        }
    }

    #[test]
    fn serves_ranges() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("v.mp4"), b"0123456789").unwrap();
        fs::write(dir.path().join("empty.mp4"), b"").unwrap();
        let big = MAX_CHUNK as usize + 10;
        fs::write(dir.path().join("big.mp4"), vec![7u8; big]).unwrap();
        let p = Previews::default();
        p.set("a", String::new(), Some(&dir.path().join("a.html"))).unwrap();
        let part = |range: &str| {
            let res = ask(&p, "/a/v.mp4", Some(range));
            let shown = res.headers().get("content-range").map(|v| v.to_str().unwrap().to_owned()).unwrap_or_default();
            (res.status().as_u16(), shown, String::from_utf8(res.into_body()).unwrap())
        };
        assert_eq!(part("bytes=0-1"), (206, "bytes 0-1/10".into(), "01".into()));
        assert_eq!(part("bytes=4-"), (206, "bytes 4-9/10".into(), "456789".into()));
        assert_eq!(part("bytes=8-99"), (206, "bytes 8-9/10".into(), "89".into()));
        assert_eq!(part("bytes=-3"), (206, "bytes 7-9/10".into(), "789".into()));
        assert_eq!(part("bytes=-99"), (206, "bytes 0-9/10".into(), "0123456789".into()));
        for bad in ["bytes=10-", "bytes=-0"] {
            assert_eq!(part(bad), (416, "bytes */10".into(), String::new()), "{bad}");
        }
        for ignored in ["bytes=5-2", "bytes=a-b", "bytes=0-1,4-5", "items=0-1", "bytes=99999999999999999999-"] {
            assert_eq!(part(ignored).0, 200, "{ignored}");
        }
        assert_eq!(ask(&p, "/a/empty.mp4", Some("bytes=0-1")).status(), 416);
        let res = ask(&p, "/a/big.mp4", Some("bytes=0-"));
        assert_eq!((res.body().len() as u64, res.headers()["content-range"].to_str().unwrap()), (MAX_CHUNK, format!("bytes 0-{}/{big}", MAX_CHUNK - 1).as_str()));
    }

    #[test]
    fn puts_the_link_script_where_the_page_cannot_swallow_it() {
        for (before, after) in [
            ("", ""), ("", "<h1>Hi"), ("", "text <!doctype html>"), ("", "<!-- never closed <!doctype html>"), ("", "<!doctype"), ("", "é"),
            ("<!doctype html>", "<html><script>let a = 1"), ("\u{feff}\n <!DOCTYPE HTML PUBLIC \"-//W3C//DTD\">", "<p>"),
            ("<!-- a > b --><!doctype html>", "<!-- open"), ("<!--><!doctype html>", ""), ("<!---><!doctype html>", ""), ("<!-- x --!><!doctype html>", ""),
            ("<?xml version=\"1.0\"?>\n<!DOCTYPE html>", "<html>"),
        ] {
            assert_eq!(with_link_script(&format!("{before}{after}")), format!("{before}{LINK_SCRIPT}{after}"));
        }
    }
}
