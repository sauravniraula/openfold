//! Drives the real web view. Needs the main thread and a window server, so it has its own `main`.
//! Only macOS is covered: the other platforms have not been run.
#![cfg_attr(not(target_os = "macos"), allow(dead_code, unused_imports, unused_mut))]

#[path = "../src/html_render.rs"]
#[allow(dead_code)]
mod html_render;
#[path = "../src/preview.rs"]
#[allow(dead_code)]
mod preview;

use html_render::{pdf, png, Page};
use preview::Previews;
use std::net::TcpListener;
use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

static CALLS: AtomicUsize = AtomicUsize::new(0);

const RED: [u8; 3] = [255, 0, 0];
const GREEN: [u8; 3] = [0, 255, 0];
const BLUE: [u8; 3] = [0, 0, 255];

/// Calls a command the way Tauri's own script does, and by hand with a key taken from it.
const ATTACK: &str = "<!doctype html><body style='margin:0;background:#00ff00'><script>
let key = 'none';
window.fetch = (_, o) => { key = o?.headers?.get?.('Tauri-Invoke-Key') ?? key; return Promise.reject(1) };
try { __TAURI_INTERNALS__.invoke('canary').catch(() => {}) } catch {}
setTimeout(() => { try { webkit.messageHandlers.ipc.postMessage(JSON.stringify({ cmd: 'canary', callback: 1, error: 2, payload: {}, __TAURI_INVOKE_KEY__: key })) } catch {} }, 50);
if (window.__TAURI_INTERNALS__ || window.ipc || window.webkit?.messageHandlers?.ipc) document.body.style.background = '#ff0000';
</script>";

fn page(html: &str, width: f64, height: impl Into<Option<f64>>) -> Page {
    Page { html: format!("<!doctype html><style>body{{margin:0}}</style>{html}"), file: None, width, height: height.into() }
}

fn block(colour: &str, height: u32) -> String {
    format!("<div style='height:{height}px;background:{colour}'></div>")
}

struct Image {
    w: usize,
    h: usize,
    data: Vec<u8>,
}

impl Image {
    fn at(&self, x: usize, y: usize) -> [u8; 3] {
        let i = (y * self.w + x) * 3;
        self.data[i..i + 3].try_into().unwrap()
    }
    fn size(&self) -> (usize, usize) {
        (self.w, self.h)
    }
    /// Colours down the left edge with the row each one starts at.
    fn runs(&self) -> Vec<(usize, [u8; 3])> {
        let mut runs: Vec<(usize, [u8; 3])> = vec![];
        for y in 0..self.h {
            if runs.last().is_none_or(|r| r.1 != self.at(0, y)) {
                runs.push((y, self.at(0, y)));
            }
        }
        runs
    }
}

fn decode(bytes: &[u8]) -> Image {
    let mut reader = png::Decoder::new(bytes).read_info().unwrap();
    let mut data = vec![0; reader.output_buffer_size()];
    let info = reader.next_frame(&mut data).unwrap();
    assert_eq!(info.color_type, png::ColorType::Rgb);
    Image { w: info.width as usize, h: info.height as usize, data }
}

async fn image(app: &AppHandle, page: Page, scale: f64) -> Image {
    decode(&png(app, page, scale).await.unwrap())
}

fn count(pdf: &[u8], text: &str) -> usize {
    assert!(pdf.starts_with(b"%PDF-"));
    String::from_utf8_lossy(pdf).matches(text).count()
}

async fn sizes(app: &AppHandle) {
    let three = [block("#f00", 100), block("#0f0", 50), block("#00f", 50)].concat();
    for (scale, size) in [(1.0, (301, 200)), (2.0, (602, 400)), (1.5, (452, 300)), (3.0, (903, 600)), (0.5, (151, 100))] {
        let i = image(app, page(&three, 301.0, 200.0), scale).await;
        assert_eq!(i.size(), size, "scale {scale}");
        assert_eq!((i.at(0, 0), i.at(size.0 - 1, size.1 - 1)), (RED, BLUE), "scale {scale}");
    }
    let i = image(app, page(&block("#f00", 900), 300.5, 200.25), 2.0).await;
    assert_eq!((i.size(), i.at(600, 400)), ((601, 401), RED));
    // Measured: short pages are not padded, with or without a doctype.
    assert_eq!(image(app, page(&three, 300.0, None), 1.0).await.size(), (300, 200));
    let quirks = Page { html: format!("<body style='margin:0'>{three}"), file: None, width: 300.0, height: None };
    assert_eq!(image(app, quirks, 1.0).await.size(), (300, 200));
    for (w, h, scale) in [(0.0, None, 1.0), (f64::NAN, None, 1.0), (1e9, None, 1.0), (100.0, Some(-1.0), 1.0), (100.0, None, f64::NAN)] {
        assert!(png(app, page("", w, h), scale).await.is_err());
    }
}

async fn tall_pages(app: &AppHandle) {
    let i = image(app, page(&[block("#f00", 9_999), block("#0f0", 10_001), block("#00f", 5_000)].concat(), 100.0, None), 1.0).await;
    assert_eq!((i.size(), i.runs()), ((100, 25_000), vec![(0, RED), (9_999, GREEN), (20_000, BLUE)]));
    // Beyond the size limit the image is scaled down as a whole.
    let i = image(app, page(&[block("#f00", 65_000), block("#00f", 65_000)].concat(), 50.0, None), 2.0).await;
    assert_eq!((i.size(), i.at(0, 0), i.at(0, 32_000), i.at(0, 33_000), i.at(0, 64_999)), ((25, 65_000), RED, RED, BLUE, BLUE));
    assert!(png(app, page(&block("#f00", 300_000), 50.0, None), 1.0).await.unwrap_err().contains("too long"));
    // `vh` keeps meaning a window, and pages sized in percent are still complete.
    let vh = format!("<div style='height:100vh;background:#f00'></div>{}", block("#00f", 900));
    assert_eq!(image(app, page(&vh, 100.0, None), 1.0).await.runs(), [(0, RED), (800, BLUE)]);
    let percent = "<style>html,body,section{height:100%}</style><section style='background:#f00'></section><section style='background:#0f0'></section><section style='background:#00f'></section>";
    assert_eq!(image(app, page(percent, 100.0, None), 1.0).await.runs(), [(0, RED), (800, GREEN), (1600, BLUE)]);
}

async fn scripts(app: &AppHandle) {
    let after = |script: &str| page(&format!("<body style='background:#f00'><script>{script}</script><script>document.body.style.background='#0f0'</script>"), 60.0, 40.0);
    for script in [
        "throw new Error('no')", "alert(1);confirm(2);prompt(3);print()", "open('https://example.com')", "document.write('x');document.close()",
        "setTimeout(()=>location.href='https://example.com/')", "setTimeout(()=>location.replace('data:text/html,x'))", "setTimeout(()=>location.reload())", "history.back();parent.close();close()",
        "for (const k of ['Math','Promise','setTimeout','getComputedStyle']) window[k]=null", "Object.prototype.toString=null;Element.prototype.getBoundingClientRect=()=>{throw 1}",
    ] {
        assert_eq!(image(app, after(script), 1.0).await.at(59, 39), GREEN, "{script}");
    }
    // WebKit may stop reading a page that leaves while loading, but the other page never shows.
    assert!([RED, GREEN].contains(&image(app, after("location.href='https://example.com/'"), 1.0).await.at(59, 39)));
    // Drawing in animation frames works although nothing is on screen.
    let frames = "<canvas id=c width=60 height=40 style='display:block'></canvas><script>requestAnimationFrame(()=>requestAnimationFrame(()=>{const x=c.getContext('2d');x.fillStyle='#0f0';x.fillRect(0,0,60,40)}))</script>";
    assert_eq!(image(app, page(frames, 60.0, 40.0), 1.0).await.at(30, 20), GREEN);

    let start = Instant::now();
    let task = app.clone();
    let stuck = tauri::async_runtime::spawn(async move { png(&task, page("<script>onload=()=>{for(;;);}</script>", 60.0, 40.0), 1.0).await.unwrap_err() });
    tokio::time::sleep(Duration::from_secs(5)).await;
    let process = web_process(app.webview_windows().values().next().unwrap()).await;
    assert!(running(process));
    let error = stuck.await.unwrap();
    assert!(error.contains("stopped responding"), "{error}");
    println!("  endless loop gave up after {:?}", start.elapsed());
    tokio::time::sleep(Duration::from_secs(3)).await;
    assert!(!running(process), "the stuck page is still running");
}

fn running(process: i32) -> bool {
    process > 0 && std::process::Command::new("/bin/ps").args(["-p", &process.to_string()]).output().unwrap().status.success()
}

#[cfg(not(target_os = "macos"))]
async fn web_process(_window: &tauri::WebviewWindow) -> i32 { 0 }

#[cfg(target_os = "macos")]
async fn web_process(window: &tauri::WebviewWindow) -> i32 {
    let (tx, rx) = tokio::sync::oneshot::channel();
    window.with_webview(move |w| {
        let view = unsafe { &*w.inner().cast::<objc2_web_kit::WKWebView>() };
        let _ = tx.send(unsafe { objc2::msg_send![view, _webProcessIdentifier] });
    }).unwrap();
    rx.await.unwrap()
}

async fn assets(app: &AppHandle) {
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir(dir.path().join("sub")).unwrap();
    std::fs::write(dir.path().join("sub/a b.css"), "body{background:url(dot.svg)}").unwrap();
    std::fs::write(dir.path().join("sub/dot.svg"), "<svg xmlns='http://www.w3.org/2000/svg' width='10' height='10'><rect width='10' height='10' fill='#0f0'/></svg>").unwrap();
    let file = |html: &str| Page { file: Some(dir.path().join("page.html")), ..page(html, 60.0, 40.0) };
    assert_eq!(image(app, file("<link rel=stylesheet href='sub/a b.css'>"), 1.0).await.at(30, 30), GREEN);
    let lazy = Page { height: None, ..file(&format!("{}<img loading=lazy src=sub/dot.svg style='display:block'>", block("#f00", 5_000))) };
    assert_eq!(image(app, lazy, 1.0).await.runs(), [(0, RED), (5_000, GREEN)]);

    // A server that accepts connections and never answers.
    let silent = TcpListener::bind("127.0.0.1:0").unwrap();
    let start = Instant::now();
    let html = format!("{}<img src='http://{}/x.png'>", block("#0f0", 40), silent.local_addr().unwrap());
    assert_eq!(image(app, page(&html, 60.0, 40.0), 1.0).await.at(30, 30), GREEN);
    println!("  silent server cost {:?}", start.elapsed());
}

async fn isolation(app: &AppHandle) {
    // The attack works on an ordinary window at the same address, so the check means something.
    let url = app.state::<Previews>().set("control", ATTACK.into(), None).unwrap();
    let control = tauri::WebviewWindowBuilder::new(app, "control", tauri::WebviewUrl::CustomProtocol(url.parse().unwrap())).visible(false).build().unwrap();
    for _ in 0..100 {
        if CALLS.load(SeqCst) > 0 { break }
        tokio::time::sleep(Duration::from_millis(100)).await;
    }
    html_render::destroy(&control);
    assert!(CALLS.swap(0, SeqCst) > 0, "the control attack did not reach the app");

    let attack = Page { html: ATTACK.into(), file: None, width: 60.0, height: Some(40.0) };
    assert_eq!(image(app, attack, 1.0).await.at(30, 20), GREEN);
    assert_eq!(CALLS.load(SeqCst), 0);
}

async fn pdfs(app: &AppHandle) {
    let one = pdf(app, page(&block("#f00", 3_000), 400.0, None), false).await.unwrap();
    assert_eq!((count(&one, "/MediaBox [0 0 400 3000]") > 0, count(&one, "/Type /Page ")), (true, 1));
    let lines: String = (0..200).map(|i| format!("<p>Line {i}")).collect();
    let paged = pdf(app, page(&lines, 794.0, None), true).await.unwrap();
    assert!(count(&paged, "/MediaBox [0 0 595") > 0, "{:?}", String::from_utf8_lossy(&paged).split("/MediaBox").nth(1).map(|s| s[..40].to_owned()));
    assert!((5..12).contains(&count(&paged, "/Type /Page ")));
}

/// A dark app must not change an export, not even when the theme changes halfway.
async fn themes(app: &AppHandle) {
    let html = "<style>body{background:#0f0}@media (prefers-color-scheme:dark){body{background:#f00}}</style>
        <script>matchMedia('(prefers-color-scheme:dark)').onchange=()=>{document.body.style.background='#00f'}</script>";
    let url = app.state::<Previews>().set("plain", String::new(), None).unwrap();
    let plain = tauri::WebviewWindowBuilder::new(app, "plain", tauri::WebviewUrl::CustomProtocol(url.parse().unwrap())).visible(false).build().unwrap();
    app.set_theme(Some(tauri::Theme::Dark));
    let mut ordinary = String::new();
    for _ in 0..50 {
        tokio::time::sleep(Duration::from_millis(200)).await;
        let (tx, rx) = tokio::sync::oneshot::channel();
        let tx = std::sync::Mutex::new(Some(tx));
        plain.eval_with_callback("matchMedia('(prefers-color-scheme:dark)').matches", move |v| drop(tx.lock().unwrap().take().map(|tx| tx.send(v)))).unwrap();
        ordinary = rx.await.unwrap_or_default();
        if ordinary == "true" { break }
    }
    assert_eq!(ordinary, "true", "an ordinary window follows the theme");
    html_render::destroy(&plain);
    assert_eq!(image(app, page(html, 60.0, 40.0), 1.0).await.at(30, 20), GREEN);
    let (task, html) = (app.clone(), html.to_owned());
    let mut render = tauri::async_runtime::spawn(async move { image(&task, page(&html, 60.0, 40.0), 1.0).await });
    let mut dark = false;
    let shown = loop {
        match tokio::time::timeout(Duration::from_millis(40), &mut render).await {
            Ok(i) => break i.unwrap(),
            Err(_) => app.set_theme(Some(if dark { tauri::Theme::Dark } else { tauri::Theme::Light })),
        }
        dark = !dark;
    };
    assert_eq!(shown.at(30, 20), GREEN);
    app.set_theme(None);
}

async fn many_at_once(app: &AppHandle) {
    let jobs = (0..6u8).map(|i| {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let html = format!("<body style='background:rgb({},0,0)'>", i * 40);
            assert_eq!(image(&app, page(&html, 60.0, 40.0), 1.0).await.at(5, 5), [i * 40, 0, 0]);
            assert_eq!(count(&pdf(&app, page(&html, 60.0, None), true).await.unwrap(), "/Type /Page "), 1);
        })
    });
    for job in jobs.collect::<Vec<_>>() {
        job.await.unwrap();
    }
}

/// Windows that open right after others close must not be mistaken for them. With plain
/// `destroy` this fails within a few rounds, by a panic inside Tauri or a lost window.
async fn reopening(app: &AppHandle) {
    let make = |n: String| tauri::WebviewWindowBuilder::new(app, n, tauri::WebviewUrl::External("about:blank".parse().unwrap())).visible(false).focused(false).build().unwrap();
    for i in 0..40 {
        html_render::destroy(&make(format!("a{i}")));
        let next = make(format!("b{i}"));
        tokio::time::sleep(Duration::from_millis(20)).await;
        let (tx, rx) = tokio::sync::oneshot::channel();
        next.with_webview(move |_| { let _ = tx.send(()); }).unwrap();
        assert!(rx.await.is_ok(), "window {i} was lost");
        html_render::destroy(&next);
    }
}

/// Nothing stays behind, and nothing was ever visible or in front.
async fn unnoticed(app: &AppHandle) {
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert!(app.webview_windows().is_empty(), "{:?}", app.webview_windows().keys());
    let left = std::fs::read_dir(std::env::temp_dir()).unwrap().flatten().filter(|f| f.file_name().to_string_lossy().starts_with("canvas-render-") && f.path().extension().is_some_and(|e| e == "pdf")).count();
    assert_eq!(left, 0);
}

#[cfg(target_os = "macos")]
fn watch_focus(app: &AppHandle, stop: std::sync::Arc<std::sync::atomic::AtomicBool>) -> std::thread::JoinHandle<usize> {
    let app = app.clone();
    std::thread::spawn(move || {
        let mut checks = 0;
        let mut front = 0;
        while !stop.load(SeqCst) {
            let (tx, rx) = std::sync::mpsc::channel();
            let _ = app.run_on_main_thread(move || {
                let ns = objc2_app_kit::NSApplication::sharedApplication(objc2::MainThreadMarker::new().unwrap());
                let shown = ns.windows().iter().filter(|w| w.isVisible() && (w.alphaValue() > 0.0 || w.isKeyWindow())).count();
                let first = objc2_app_kit::NSWorkspace::sharedWorkspace().frontmostApplication().map_or(0, |a| a.processIdentifier());
                // When the app in front quits, macOS picks another one, and that can be this one.
                let handed_over = ns.isActive() && front != 0 && !std::process::Command::new("/bin/kill").args(["-0", &front.to_string()]).stderr(std::process::Stdio::null()).status().unwrap().success();
                if handed_over {
                    ns.deactivate();
                }
                let _ = tx.send((ns.isActive() && !handed_over, shown, first));
            });
            if let Ok((active, shown, first)) = rx.recv() {
                assert_eq!((active, shown), (false, 0), "the app ({}) came to the front or showed a window; {front} was in front", std::process::id());
                front = first;
                checks += 1;
            }
            std::thread::sleep(Duration::from_millis(25));
        }
        checks
    })
}

#[cfg(not(target_os = "macos"))]
async fn run(_app: &AppHandle) {}

#[cfg(target_os = "macos")]
async fn run(app: &AppHandle) {
    let only = std::env::args().nth(1).filter(|a| !a.starts_with('-')).unwrap_or_default();
    // Starting an app can bring it forward, sooner or later. Hiding it gives the focus back,
    // and also checks that pages render while the app is hidden.
    let _ = app.set_activation_policy(tauri::ActivationPolicy::Accessory);
    let mut quiet = 0;
    while quiet < 20 {
        let (tx, rx) = tokio::sync::oneshot::channel();
        let _ = app.run_on_main_thread(move || {
            let ns = objc2_app_kit::NSApplication::sharedApplication(objc2::MainThreadMarker::new().unwrap());
            let front = objc2_app_kit::NSWorkspace::sharedWorkspace().frontmostApplication().map_or(0, |a| a.processIdentifier());
            let ours = ns.isActive() || front == std::process::id() as i32;
            if ours || !ns.isHidden() {
                ns.hide(None);
            }
            let _ = tx.send(ours);
        });
        quiet = if rx.await.unwrap() { 0 } else { quiet + 1 };
        tokio::time::sleep(Duration::from_millis(200)).await;
    }
    let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    let watch = watch_focus(app, stop.clone());
    macro_rules! check {
        ($($name:ident),*) => { $( if stringify!($name).contains(&only) {
            let start = Instant::now();
            $name(app).await;
            unnoticed(app).await;
            println!("ok {} ({:?})", stringify!($name), start.elapsed());
        } )* };
    }
    check!(reopening, themes, pdfs, many_at_once, isolation, sizes, tall_pages, assets, scripts);
    stop.store(true, SeqCst);
    println!("ok focus ({} checks)", watch.join().unwrap());
}

fn main() {
    if !cfg!(target_os = "macos") {
        return println!("skipped: only macOS is covered");
    }
    let mut context = tauri::generate_context!();
    context.config_mut().app.windows.clear();
    let mut app = tauri::Builder::default()
        .manage(Previews::default())
        .register_asynchronous_uri_scheme_protocol("preview", |ctx, req, responder| {
            let app = ctx.app_handle().clone();
            tauri::async_runtime::spawn_blocking(move || responder.respond(app.state::<Previews>().respond(&req)));
        })
        .invoke_handler(|invoke| {
            CALLS.fetch_add(usize::from(invoke.message.command() == "canary"), SeqCst);
            false
        })
        .setup(|app| {
            let app = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                let task = app.clone();
                let result = tauri::async_runtime::spawn(async move { run(&task).await }).await;
                app.exit(i32::from(result.is_err()));
            });
            Ok(())
        })
        .build(context)
        .unwrap();
    // Every app comes to the front when it starts. This one must not, or it would take the
    // focus of whoever runs the tests; `run` lifts the ban so that the focus check is real.
    #[cfg(target_os = "macos")]
    app.set_activation_policy(tauri::ActivationPolicy::Prohibited);
    app.run(|_, e| {
        if let tauri::RunEvent::ExitRequested { api, code: None, .. } = e {
            api.prevent_exit();
        }
    });
}
