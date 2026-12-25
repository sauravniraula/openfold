//! The fonts text can be set in: those of the system, files the person added, and families from Google Fonts.
//!
//! Added fonts are copied into the app's own folder, so they keep working offline and when the original file
//! is gone. Google is only contacted to show its list and to download a family that was picked.

use crate::export::{self, AddedFace};
use crate::{data_dir, files, DialogGuard, Reply};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime};
use tauri::ipc::Response;
use tauri::{AppHandle, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

const CATALOG: &str = "https://fonts.google.com/metadata/fonts";
const CATALOG_AGE: Duration = Duration::from_secs(7 * 24 * 60 * 60);
const MAX_FONT: usize = 80 << 20;

#[derive(Clone, Serialize, Deserialize, PartialEq, Debug)]
struct Face {
    file: String,
    /// The weights it covers. Both are the same unless the font is variable.
    from: u16,
    to: u16,
    italic: bool,
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Debug)]
pub struct Added {
    family: String,
    /// `file` or `google`.
    source: String,
    faces: Vec<Face>,
}

#[derive(Serialize)]
pub struct Fonts {
    system: Vec<String>,
    added: Vec<Added>,
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Debug)]
pub struct GoogleFont {
    family: String,
    category: String,
    weights: Vec<u16>,
}

/// Changes to the list happen one at a time.
static CHANGING: Mutex<()> = Mutex::new(());

fn folder(app: &AppHandle) -> Reply<PathBuf> {
    Ok(data_dir(app)?.join("fonts"))
}

/// Without a list, or with a damaged one, there are no added fonts.
fn read(dir: &Path) -> Vec<Added> {
    std::fs::read(dir.join("fonts.json")).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn write(dir: &Path, fonts: &[Added]) -> Reply<()> {
    files::write_atomic(&dir.join("fonts.json"), &serde_json::to_vec_pretty(fonts).map_err(|e| e.to_string())?)?;
    #[cfg(not(test))]
    offer(dir, fonts);
    Ok(())
}

/// Lets the exporters use the added fonts.
fn offer(dir: &Path, fonts: &[Added]) {
    let faces = fonts.iter().flat_map(|a| a.faces.iter().map(|f| AddedFace { family: a.family.clone(), path: dir.join(&f.file), from: f.from, to: f.to, italic: f.italic }));
    export::set_added(faces.collect());
}

pub fn start(app: &AppHandle) {
    if let Ok(dir) = folder(app) {
        offer(&dir, &read(&dir));
    }
}

/// Keeps a font under its family. A face of the same weight and slant is replaced.
fn keep(dir: &Path, family: &str, source: &str, fonts: Vec<(Vec<u8>, export::FaceInfo)>) -> Reply<()> {
    let _one = CHANGING.lock().unwrap();
    std::fs::create_dir_all(dir).map_err(|e| files::explain(&e))?;
    let mut all = read(dir);
    let i = all.iter().position(|a| a.family.eq_ignore_ascii_case(family)).unwrap_or_else(|| {
        all.push(Added { family: family.into(), source: source.into(), faces: vec![] });
        all.len() - 1
    });
    all[i].source = source.into();
    for (bytes, info) in fonts {
        let hash: String = Sha256::digest(&bytes).iter().take(12).map(|b| format!("{b:02x}")).collect();
        let file = format!("{hash}.{}", if bytes.starts_with(b"OTTO") { "otf" } else { "ttf" });
        files::write_atomic(&dir.join(&file), &bytes)?;
        all[i].faces.retain(|f| (f.from, f.to, f.italic) != (info.from, info.to, info.italic));
        all[i].faces.push(Face { file, from: info.from, to: info.to, italic: info.italic });
    }
    all.sort_by_key(|a| a.family.to_lowercase());
    write(dir, &all)?;
    tidy(dir, &all);
    Ok(())
}

/// Removes font files nothing uses any more.
fn tidy(dir: &Path, all: &[Added]) {
    for entry in std::fs::read_dir(dir).into_iter().flatten().flatten() {
        let name = entry.file_name().to_string_lossy().into_owned();
        if (name.ends_with(".ttf") || name.ends_with(".otf")) && !all.iter().any(|a| a.faces.iter().any(|f| f.file == name)) {
            let _ = std::fs::remove_file(entry.path());
        }
    }
}

/// Adds font files and returns the names of their families.
fn add_files(dir: &Path, paths: &[PathBuf]) -> Reply<Vec<String>> {
    let (mut added, mut errors) = (Vec::new(), Vec::new());
    for path in paths {
        let done = std::fs::metadata(path).map_err(|e| files::explain(&e)).and_then(|m| if m.len() > MAX_FONT as u64 { Err("It is too large for a font.".into()) } else { Ok(()) })
            .and_then(|()| std::fs::read(path).map_err(|e| files::explain(&e)))
            .and_then(|bytes| Ok((export::inspect(&bytes)?, bytes)))
            .and_then(|(info, bytes)| keep(dir, &info.family.clone(), "file", vec![(bytes, info.clone())]).map(|()| info.family));
        match done {
            Ok(family) => if !added.contains(&family) { added.push(family) },
            Err(e) => errors.push(format!("“{}” could not be added. {e}", files::file_name(path))),
        }
    }
    // What did work is there. Only a complete failure is an error.
    if added.is_empty() && !errors.is_empty() { Err(errors.join("\n")) } else { Ok(added) }
}

#[cfg(target_os = "macos")]
fn system(app: &AppHandle) -> Vec<String> {
    let (tx, rx) = std::sync::mpsc::channel();
    let _ = app.run_on_main_thread(move || {
        let names = objc2::MainThreadMarker::new().map(|mark| objc2_app_kit::NSFontManager::sharedFontManager(mark).availableFontFamilies().iter().map(|n| n.to_string()).collect::<Vec<_>>());
        let _ = tx.send(names.unwrap_or_default());
    });
    rx.recv_timeout(Duration::from_secs(5)).ok().filter(|n| !n.is_empty()).unwrap_or_else(export::families)
}
#[cfg(not(target_os = "macos"))]
fn system(_: &AppHandle) -> Vec<String> {
    export::families()
}

#[tauri::command]
pub async fn font_list(app: AppHandle) -> Reply<Fonts> {
    // Names that start with a dot are the system's own and cannot be asked for.
    let mut names: Vec<String> = system(&app).into_iter().filter(|n| !n.starts_with('.')).collect();
    names.sort_by_key(|n| n.to_lowercase());
    names.dedup();
    Ok(Fonts { system: names, added: read(&folder(&app)?) })
}

#[tauri::command]
pub async fn font_file(app: AppHandle, file: String) -> Reply<Response> {
    let dir = folder(&app)?;
    if !read(&dir).iter().any(|a| a.faces.iter().any(|f| f.file == file)) {
        return Err("There is no such font.".into());
    }
    std::fs::read(dir.join(file)).map(Response::new).map_err(|e| files::explain(&e))
}

/// Asks for font files. The list is empty when nothing was picked.
#[tauri::command]
pub async fn font_import(app: AppHandle, window: WebviewWindow) -> Reply<Vec<String>> {
    let picked: Vec<PathBuf> = {
        let _open = DialogGuard::new(&app);
        let picked = app.dialog().file().set_parent(&window).add_filter("Fonts", &["ttf", "otf"]).blocking_pick_files();
        picked.unwrap_or_default().into_iter().filter_map(|p| p.into_path().ok()).collect()
    };
    #[cfg(debug_assertions)]
    let picked = crate::debug::chosen(picked);
    add_files(&folder(&app)?, &picked)
}

/// Adds one font file for an MCP client, which may name any path while its call is running.
pub fn add_path(app: &AppHandle, path: PathBuf) -> Reply<Vec<String>> {
    add_files(&folder(app)?, &[path])
}

#[tauri::command]
pub async fn font_remove(app: AppHandle, family: String) -> Reply<()> {
    let _one = CHANGING.lock().unwrap();
    let dir = folder(&app)?;
    let mut all = read(&dir);
    all.retain(|a| a.family != family);
    write(&dir, &all)?;
    tidy(&dir, &all);
    Ok(())
}

async fn fetch(url: &str, limit: usize) -> Reply<Vec<u8>> {
    let offline = |_| "Google Fonts could not be reached. Check the internet connection and try again.".to_string();
    let http = reqwest::Client::builder().https_only(true).connect_timeout(Duration::from_secs(10)).timeout(Duration::from_secs(180)).build().map_err(|e| e.to_string())?;
    let mut reply = http.get(url).send().await.map_err(offline)?;
    if !reply.status().is_success() {
        return Err(format!("Google Fonts answered with an error ({}).", reply.status().as_u16()));
    }
    let mut body = Vec::new();
    while let Some(chunk) = reply.chunk().await.map_err(offline)? {
        body.extend_from_slice(&chunk);
        if body.len() > limit {
            return Err("The download is too large.".into());
        }
    }
    Ok(body)
}

/// The families of Google's list, most used first. Those without an upright style are left out.
fn read_catalog(body: &[u8]) -> Reply<Vec<GoogleFont>> {
    let start = body.iter().position(|b| *b == b'{').unwrap_or(0);
    let json: serde_json::Value = serde_json::from_slice(&body[start..]).map_err(|_| "Google Fonts sent a list that could not be read.")?;
    let mut all: Vec<(u64, GoogleFont)> = json["familyMetadataList"].as_array().into_iter().flatten().filter_map(|f| {
        let mut weights: Vec<u16> = f["fonts"].as_object()?.keys().filter_map(|k| k.parse().ok()).collect();
        weights.sort_unstable();
        let font = GoogleFont { family: f["family"].as_str()?.into(), category: f["category"].as_str().unwrap_or_default().into(), weights };
        (!font.weights.is_empty()).then(|| (f["popularity"].as_u64().unwrap_or(u64::MAX), font))
    }).collect();
    if all.is_empty() {
        return Err("Google Fonts sent a list that could not be read.".into());
    }
    all.sort_by_key(|(rank, _)| *rank);
    Ok(all.into_iter().map(|(_, f)| f).collect())
}

async fn catalog(app: &AppHandle) -> Reply<Vec<GoogleFont>> {
    let path = folder(app)?.join("google.json");
    let known: Option<Vec<GoogleFont>> = std::fs::read(&path).ok().and_then(|b| serde_json::from_slice(&b).ok());
    let fresh = std::fs::metadata(&path).and_then(|m| m.modified()).ok().and_then(|t| SystemTime::now().duration_since(t).ok()).is_some_and(|age| age < CATALOG_AGE);
    if let (Some(known), true) = (&known, fresh) {
        return Ok(known.clone());
    }
    match fetch(CATALOG, 30 << 20).await.and_then(|b| read_catalog(&b)) {
        Ok(list) => {
            let _ = std::fs::create_dir_all(path.parent().unwrap());
            let _ = serde_json::to_vec(&list).map(|b| files::write_atomic(&path, &b));
            Ok(list)
        }
        // An old list is better than none.
        Err(e) => known.ok_or(e),
    }
}

#[tauri::command]
pub async fn font_catalog(app: AppHandle) -> Reply<Vec<GoogleFont>> {
    catalog(&app).await
}

/// The weights for ordinary and bold text, out of those a family has.
fn wanted(weights: &[u16]) -> Vec<u16> {
    let plain = weights.iter().copied().min_by_key(|w| w.abs_diff(400));
    let bold = weights.iter().copied().find(|w| *w >= 600).filter(|w| Some(*w) != plain);
    plain.into_iter().chain(bold).collect()
}

/// Weight and address of each file in the style sheet Google answers with.
fn read_css(css: &str) -> Vec<(u16, String)> {
    css.split("@font-face").skip(1).filter_map(|rule| {
        let after = |mark: &str| rule.split_once(mark).map(|(_, rest)| rest.trim_start());
        let weight = after("font-weight:")?.split(';').next()?.trim().parse().ok()?;
        let url = after("url(")?.split(')').next()?.trim_matches(['"', '\'']);
        url.starts_with("https://fonts.gstatic.com/").then(|| (weight, url.to_owned()))
    }).collect()
}

/// Downloads a family from Google Fonts and returns its exact name.
#[tauri::command]
pub async fn font_google(app: AppHandle, family: String) -> Reply<String> {
    let font = catalog(&app).await?.into_iter().find(|f| f.family.eq_ignore_ascii_case(family.trim())).ok_or_else(|| format!("Google Fonts has no family named “{family}”."))?;
    let weights = wanted(&font.weights).iter().map(u16::to_string).collect::<Vec<_>>().join(";");
    let url = url::Url::parse_with_params("https://fonts.googleapis.com/css2", [("family", format!("{}:wght@{weights}", font.family))]).map_err(|e| e.to_string())?;
    let css = String::from_utf8(fetch(url.as_str(), 4 << 20).await?).map_err(|_| "Google Fonts sent an answer that could not be read.")?;
    let mut fonts = Vec::new();
    for (weight, url) in read_css(&css) {
        let bytes = fetch(&url, MAX_FONT).await?;
        // The file has to be a font, but its weight is what Google says.
        export::inspect(&bytes)?;
        fonts.push((bytes, export::FaceInfo { family: font.family.clone(), from: weight, to: weight, italic: false }));
    }
    if fonts.is_empty() {
        return Err(format!("“{}” could not be downloaded from Google Fonts.", font.family));
    }
    keep(&folder(&app)?, &font.family, "google", fonts)?;
    Ok(font.family)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_catalog_most_used_first() {
        let list = read_catalog(br#")]}'
            {"familyMetadataList":[
              {"family":"Rare","category":"Serif","popularity":9,"fonts":{"700":{},"400":{},"400i":{}}},
              {"family":"Slanted","category":"Display","popularity":2,"fonts":{"400i":{}}},
              {"family":"Common","category":"Sans Serif","popularity":1,"fonts":{"300":{}}}]}"#).unwrap();
        assert_eq!(list.iter().map(|f| (f.family.as_str(), f.weights.clone())).collect::<Vec<_>>(), [("Common", vec![300]), ("Rare", vec![400, 700])]);
        assert!(read_catalog(b"<html>").is_err());
        assert!(read_catalog(b"{}").is_err());
    }

    #[test]
    fn asks_only_for_weights_a_family_has() {
        assert_eq!(wanted(&[100, 400, 500, 600, 700]), [400, 600]);
        assert_eq!(wanted(&[300, 400, 700, 900]), [400, 700]);
        assert_eq!(wanted(&[400]), [400]);
        assert_eq!(wanted(&[300]), [300]);
        assert_eq!(wanted(&[700]), [700]);
    }

    #[test]
    fn takes_files_only_from_google() {
        let css = "@font-face { font-weight: 400; src: url(https://fonts.gstatic.com/a.ttf) format('truetype'); }\n@font-face { font-weight: 700; src: url(https://example.com/b.ttf); }";
        assert_eq!(read_css(css), [(400, "https://fonts.gstatic.com/a.ttf".to_string())]);
    }

    #[test]
    fn keeps_replaces_and_tidies() {
        let dir = tempfile::tempdir().unwrap();
        let dir = dir.path();
        let face = |weight| export::FaceInfo { family: "One".into(), from: weight, to: weight, italic: false };
        keep(dir, "One", "file", vec![(b"a".to_vec(), face(400)), (b"b".to_vec(), face(700))]).unwrap();
        keep(dir, "one", "google", vec![(b"c".to_vec(), face(400))]).unwrap();
        let all = read(dir);
        assert_eq!((all.len(), all[0].family.as_str(), all[0].source.as_str(), all[0].faces.len()), (1, "One", "google", 2));
        let kept = std::fs::read_dir(dir).unwrap().flatten().filter(|e| e.path().extension().is_some_and(|x| x == "ttf")).count();
        assert_eq!(kept, 2, "the replaced file is gone");
        std::fs::write(dir.join("fonts.json"), "{").unwrap();
        assert!(read(dir).is_empty());
    }

    #[test]
    fn explains_files_that_are_not_fonts() {
        let dir = tempfile::tempdir().unwrap();
        for (name, bytes, says) in [("a.ttf", &b"hello there"[..], "not a font"), ("b.ttf", b"wOF2aaaaaaaa", ".ttf or .otf"), ("c.ttf", b"ttcfaaaaaaaa", "several fonts")] {
            let path = dir.path().join(name);
            std::fs::write(&path, bytes).unwrap();
            let error = add_files(dir.path(), &[path]).unwrap_err();
            assert!(error.contains(says), "{error}");
        }
    }
}
