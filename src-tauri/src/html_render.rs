//! Renders untrusted HTML documents to PNG and PDF in a hidden web view.
//!
//! The web view belongs to a window without any capability and loads the document from
//! `preview://`, so the page runs in an opaque origin and cannot reach the app.

use crate::preview::Previews;
use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::io::Write;
use std::path::PathBuf;
use std::time::Duration;
use tauri::webview::{NewWindowResponse, PermissionResponse};
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tokio::sync::{Semaphore, SemaphorePermit};

/// How long a page may take to load. Whatever has arrived by then is rendered, so one dead
/// image host does not fail the export.
const LOAD: Duration = Duration::from_secs(10);
/// How long one step on a loaded page may take. Only a page stuck in a script exceeds it.
const STEP: Duration = Duration::from_secs(20);
/// Viewport height for pages whose height is measured, so `100vh` means an ordinary window.
const VIEWPORT: f64 = 800.0;
const MAX_WIDTH: f64 = 8_000.0;
const MAX_HEIGHT: f64 = 200_000.0;
/// Limits of the finished image. Larger pages are scaled down, never cut off.
const MAX_SIDE: f64 = 65_000.0;
const MAX_PIXELS: f64 = 120_000_000.0;
/// Height drawn at once, in CSS pixels. Taller pages are drawn in bands and joined, because
/// one bitmap for all of it could exceed what the graphics system can allocate.
const BAND: u32 = 1_024;

/// Waits for fonts and images, including lazy ones that nobody will scroll to, and moves
/// entrance animations to their end.
const SETTLE: &str = "
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (const e of document.querySelectorAll('img[loading],iframe[loading]')) e.loading = 'eager';
const image = (i) => i.complete ? i.decode().catch(() => {}) : new Promise((r) => { i.addEventListener('load', r); i.addEventListener('error', r) });
await Promise.race([Promise.all([document.fonts.ready, ...[...document.images].map(image)]), sleep(5000)]);
await sleep(150);
for (const a of document.getAnimations()) if (a.timeline instanceof DocumentTimeline) try { a.finish() } catch {}
await sleep(50);
return ''";

/// Height of the content. `scrollHeight` is never less than the viewport, so short pages are
/// measured by their elements. Without a doctype, `html` and `body` always fill the viewport.
const MEASURE: &str = "
const root = document.scrollingElement || document.documentElement;
if (root.scrollHeight > innerHeight) return String(root.scrollHeight);
const body = document.body, quirks = document.compatMode === 'BackCompat';
let bottom = 0;
const add = (e, extra = 0) => { const r = e.getBoundingClientRect(); if (r.width && r.height) bottom = Math.max(bottom, r.bottom + scrollY + extra) };
if (!quirks) add(document.documentElement);
if (body) {
  const s = getComputedStyle(body), space = (parseFloat(s.marginBottom) || 0) + (parseFloat(s.paddingBottom) || 0);
  if (!quirks || parseFloat(s.minHeight) > 0) add(body);
  for (const e of body.querySelectorAll('*')) add(e, quirks && e.parentElement === body ? space : 0);
  const text = document.createRange();
  text.selectNodeContents(body);
  add(text, quirks ? space : 0);
}
return String(Math.max(1, Math.ceil(bottom)))";

static SLOTS: Semaphore = Semaphore::const_new(3);
type Reply<T> = Result<T, String>;

pub struct Page {
    pub html: String,
    /// File whose folder relative assets resolve against.
    pub file: Option<PathBuf>,
    /// CSS pixels. The height is measured from the content when omitted.
    pub width: f64,
    pub height: Option<f64>,
}

/// A hidden window showing one document. Dropping it removes both, on success and on failure.
struct Session {
    app: AppHandle,
    id: String,
    window: Option<WebviewWindow>,
    _slot: SemaphorePermit<'static>,
}

impl Drop for Session {
    fn drop(&mut self) {
        self.app.state::<Previews>().remove(&self.id);
        if let Some(w) = self.window.take() {
            destroy(&w);
        }
    }
}

pub fn destroy(window: &WebviewWindow) {
    platform::close(window);
    let _ = window.destroy();
}

impl Session {
    async fn open(app: &AppHandle, page: Page) -> Reply<Self> {
        let ok = |v: f64, max: f64| v.is_finite() && v > 0.0 && v <= max;
        if !ok(page.width, MAX_WIDTH) || !page.height.is_none_or(|h| ok(h, MAX_HEIGHT)) {
            return Err("This page size cannot be exported.".into());
        }
        let slot = SLOTS.acquire().await.map_err(|e| e.to_string())?;
        let id = format!("render-{:016x}", RandomState::new().build_hasher().finish());
        let mut session = Session { app: app.clone(), id: id.clone(), window: None, _slot: slot };
        let url = app.state::<Previews>().set(&id, page.html, page.file.as_deref())?;
        session.window = Some(platform::open(app, &id, page.width.ceil(), page.height.unwrap_or(VIEWPORT).ceil())?);
        platform::load(session.window(), &url).await?;
        session.settle().await?;
        Ok(session)
    }

    fn window(&self) -> &WebviewWindow {
        self.window.as_ref().unwrap()
    }

    async fn settle(&self) -> Reply<()> {
        platform::script(self.window(), SETTLE).await.map(drop)
    }

    async fn measure(&self) -> Reply<f64> {
        let height: f64 = platform::script(self.window(), MEASURE).await?.parse().map_err(|_| "The page could not be measured.")?;
        if height > MAX_HEIGHT { Err("This page is too long to export as one piece.".into()) } else { Ok(height) }
    }

    /// Makes the view as tall as the page, since only what is inside the view can be captured.
    /// Returns the height, and false when the page keeps growing with its view and was put
    /// back into an ordinary one.
    async fn fit(&self, width: f64) -> Reply<(f64, bool)> {
        let mut height = self.measure().await?;
        if height <= VIEWPORT {
            return Ok((height, true));
        }
        for _ in 0..3 {
            platform::resize(self.window(), width, height, VIEWPORT).await?;
            self.settle().await?;
            let now = self.measure().await?;
            if now <= height {
                return Ok((now, true));
            }
            height = now;
        }
        platform::resize(self.window(), width, VIEWPORT, VIEWPORT).await?;
        self.settle().await?;
        Ok((self.measure().await?, false))
    }
}

pub fn new_window(app: &AppHandle, label: &str, width: f64, height: f64) -> Reply<WebviewWindow> {
    // Starts blank so that `load` can prepare the web view before the document runs.
    let blank = "about:blank".parse().map_err(|_| "Bad address")?;
    let window = WebviewWindowBuilder::new(app, label, WebviewUrl::External(blank))
        .title("").visible(false).focused(false).focusable(false).decorations(false).skip_taskbar(true).shadow(false)
        .inner_size(width, height).theme(Some(tauri::Theme::Light))
        .incognito(true).devtools(false).disable_drag_drop_handler()
        .background_throttling(tauri::utils::config::BackgroundThrottlingPolicy::Disabled)
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_download(|_, _| false)
        .on_permission_request(|_, _| PermissionResponse::Deny);
    // Elsewhere every window gets the app's menu bar, which would take up part of the page.
    #[cfg(not(target_os = "macos"))]
    let window = window.menu(tauri::menu::Menu::new(app).map_err(|e| e.to_string())?);
    // On macOS this would also block frames inside the page, so the delegate decides there.
    #[cfg(windows)]
    let window = {
        let own = format!("/{label}/");
        window.on_navigation(move |u| u.scheme() == "about" || (u.host_str() == Some("preview.localhost") && u.path() == own))
    };
    window.build().map_err(|e| format!("The page could not be opened: {e}"))
}

/// Renders a page to PNG with `scale` image pixels per CSS pixel.
pub async fn png(app: &AppHandle, page: Page, scale: f64) -> Reply<Vec<u8>> {
    if !(scale.is_finite() && scale > 0.0) {
        return Err("This image scale cannot be exported.".into());
    }
    let (width, given) = (page.width, page.height);
    let session = Session::open(app, page).await?;
    let (height, whole) = match given {
        Some(h) => (h, true),
        None => session.fit(width.ceil()).await?,
    };
    let scale = scale.min(8.0).min(MAX_SIDE / width).min(MAX_SIDE / height).min((MAX_PIXELS / (width * height)).sqrt());
    let px = |v: f64| (v * scale).round().max(1.0) as u32;
    let (out_w, out_h) = (px(width), px(height));
    // Printed to PDF first when the view cannot be made tall enough to show all of it.
    let pdf = if whole { None } else { Some(platform::pdf_page(session.window(), width.ceil(), height.ceil()).await?) };

    let mut out = Vec::new();
    let mut encoder = png::Encoder::new(&mut out, out_w, out_h);
    encoder.set_color(png::ColorType::Rgb);
    encoder.set_compression(png::Compression::Fast);
    let mut writer = encoder.write_header().map_err(|e| e.to_string())?;
    let mut image = writer.stream_writer().map_err(|e| e.to_string())?;
    let (rows, mut top) = (height.ceil() as u32, 0);
    while top < rows {
        let size = BAND.min(rows - top);
        let start = px(f64::from(top)).min(out_h) * u32::from(top > 0);
        let end = if top + size == rows { out_h } else { px(f64::from(top + size)).min(out_h) };
        let band = Band { top, rows: size, columns: width.ceil() as u32, scale, out_w, out_h: end - start };
        if band.out_h > 0 {
            let rgb = platform::draw(session.window(), band, pdf.as_deref()).await?;
            image.write_all(&rgb).map_err(|e| e.to_string())?;
        }
        top += size;
    }
    image.finish().and_then(|()| writer.finish()).map_err(|e| e.to_string())?;
    Ok(out)
}

/// A full-width strip of the page and the image rows it fills.
#[derive(Clone, Copy)]
pub struct Band {
    top: u32,
    rows: u32,
    columns: u32,
    scale: f64,
    out_w: u32,
    out_h: u32,
}

impl Band {
    /// Whole pixels, so the last column is not blended with the background.
    fn drawn_width(&self) -> f64 {
        (f64::from(self.columns) * self.scale).round().max(1.0)
    }

    /// Columns and rows to ask WebKit for, points per CSS pixel, and the size to draw it at.
    /// WebKit cuts the image to whole points, so the strip is widened until it comes out even
    /// and every pixel is exact. Scales that never do are drawn larger and sampled down.
    fn request(&self, backing: f64) -> (f64, f64, f64, (f64, f64)) {
        let ratio = self.scale / backing;
        let even = |n: u32| {
            let whole = |n: u32, by: f64| (f64::from(n) * by).fract() == 0.0;
            whole(n, self.scale).then(|| (n..n + 16).find(|n| whole(*n, ratio))).flatten().map(f64::from)
        };
        match (even(self.columns), even(self.rows)) {
            (Some(c), Some(r)) => (c, r, ratio, (c * self.scale, r * self.scale)),
            _ => (f64::from(self.columns), f64::from(self.rows), ratio.ceil(), (self.drawn_width(), f64::from(self.out_h))),
        }
    }
}

/// Prints on A4, or makes a single page as large as the content.
pub async fn pdf(app: &AppHandle, page: Page, paged: bool) -> Reply<Vec<u8>> {
    let (width, given) = (page.width.ceil(), page.height);
    let session = Session::open(app, page).await?;
    if paged {
        return platform::pdf_paged(session.window()).await;
    }
    let height = match given {
        Some(h) => h,
        None => session.fit(width).await?.0,
    };
    platform::pdf_page(session.window(), width, height.ceil()).await
}

#[cfg(any(target_os = "macos", windows))]
use callback::{once, wait};
#[cfg(any(target_os = "macos", windows))]
mod callback {
    use super::{Reply, STEP};
    use std::cell::Cell;
    use tokio::sync::oneshot;

    /// A callback to run on the main thread, and the future for its first result.
    pub fn once<T: Send + 'static>() -> (impl Fn(T) + Send + 'static, oneshot::Receiver<T>) {
        let (tx, rx) = oneshot::channel();
        let tx = Cell::new(Some(tx));
        (move |v| { if let Some(tx) = tx.take() { let _ = tx.send(v); } }, rx)
    }

    pub async fn wait<T>(rx: oneshot::Receiver<Reply<T>>) -> Reply<T> {
        match tokio::time::timeout(STEP, rx).await {
            Ok(Ok(r)) => r,
            Ok(Err(_)) => Err("The page was closed before it was rendered.".into()),
            Err(_) => Err("The page stopped responding. A script in it may never finish.".into()),
        }
    }
}

#[cfg(target_os = "macos")]
mod platform {
    use super::*;
    pub use super::new_window as open;
    use block2::RcBlock;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyObject, Bool, NSObjectProtocol, ProtocolObject};
    use objc2::{define_class, msg_send, sel, DefinedClass, MainThreadMarker, MainThreadOnly};
    use objc2_app_kit::*;
    use objc2_core_graphics::*;
    use objc2_foundation::{NSData, NSError, NSNumber, NSObject, NSPoint, NSRect, NSSize, NSString, NSURLRequest, NSURL};
    use objc2_web_kit::*;
    use std::cell::{Cell, RefCell};
    use std::collections::HashMap;
    use std::ffi::c_void;
    use tokio::sync::{mpsc, Mutex};

    /// A4 in points, with margins of about 14 mm.
    const A4: NSSize = NSSize::new(595.28, 841.89);
    const MARGIN: f64 = 40.0;
    /// CSS pixels are 1/96 inch and points 1/72 inch.
    const POINTS: f64 = 0.75;

    struct Ivars {
        url: String,
        started: Cell<bool>,
        loaded: mpsc::UnboundedSender<Reply<()>>,
        printed: RefCell<Option<Box<dyn Fn(bool)>>>,
    }

    define_class!(
        #[unsafe(super(NSObject))]
        #[thread_kind = MainThreadOnly]
        #[ivars = Ivars]
        struct Guard;

        unsafe impl NSObjectProtocol for Guard {}

        unsafe impl WKNavigationDelegate for Guard {
            /// The document may load frames, but may not replace itself with another page.
            #[unsafe(method(webView:decidePolicyForNavigationAction:decisionHandler:))]
            fn decide(&self, _view: &WKWebView, action: &WKNavigationAction, reply: &block2::DynBlock<dyn Fn(WKNavigationActionPolicy)>) {
                let allow = match unsafe { action.targetFrame() } {
                    Some(frame) if unsafe { frame.isMainFrame() } => {
                        let url = unsafe { action.request() }.URL().and_then(|u| u.absoluteString()).map(|s| s.to_string());
                        url.as_deref() == Some(&self.ivars().url) && !self.ivars().started.replace(true)
                    }
                    frame => frame.is_some(),
                };
                reply.call((if allow { WKNavigationActionPolicy::Allow } else { WKNavigationActionPolicy::Cancel },));
            }

            #[unsafe(method(webView:didFinishNavigation:))]
            fn finished(&self, _view: &WKWebView, _navigation: Option<&WKNavigation>) {
                if self.ivars().started.get() {
                    let _ = self.ivars().loaded.send(Ok(()));
                }
            }

            #[unsafe(method(webViewWebContentProcessDidTerminate:))]
            fn crashed(&self, _view: &WKWebView) {
                let _ = self.ivars().loaded.send(Err("The page crashed while it was being rendered.".into()));
            }
        }

        impl Guard {
            #[unsafe(method(printOperationDidRun:success:contextInfo:))]
            fn printed(&self, _operation: &NSPrintOperation, success: Bool, _context: *mut c_void) {
                if let Some(done) = self.ivars().printed.take() {
                    done(success.as_bool());
                }
            }
        }
    );

    thread_local! {
        /// Web views hold their delegate weakly. Only touched on the main thread.
        static GUARDS: RefCell<HashMap<String, Retained<Guard>>> = RefCell::default();
        static CLOSED: RefCell<HashMap<String, Retained<NSWindow>>> = RefCell::default();
    }

    fn on_view(window: &WebviewWindow, f: impl FnOnce(&WKWebView, MainThreadMarker) + Send + 'static) -> Reply<()> {
        window.with_webview(move |w| {
            if let Some(main) = MainThreadMarker::new() {
                f(unsafe { &*w.inner().cast::<WKWebView>() }, main)
            }
        }).map_err(|e| e.to_string())
    }

    fn message(e: *mut NSError) -> String {
        unsafe { e.as_ref() }.map_or("The page could not be rendered.".into(), |e| format!("The page could not be rendered: {}", e.localizedDescription()))
    }

    pub async fn load(window: &WebviewWindow, url: &str) -> Reply<()> {
        let (tx, mut rx) = mpsc::unbounded_channel();
        let (label, url) = (window.label().to_owned(), url.to_owned());
        on_view(window, move |view, main| unsafe {
            // Tauri's bridge hands the page a key, and with it every command of the app,
            // because `preview://` counts as local. The capability only covers plugins.
            let config = view.configuration();
            config.userContentController().removeAllUserScripts();
            config.userContentController().removeAllScriptMessageHandlers();
            let preferences = config.preferences();
            if preferences.respondsToSelector(sel!(setShouldPrintBackgrounds:)) {
                preferences.setShouldPrintBackgrounds(true);
            }
            // Exports look the same in every theme. The window's own theme is not enough,
            // because changing the app's theme replaces it.
            view.setAppearance(NSAppearance::appearanceNamed(NSAppearanceNameAqua).as_deref());
            let ivars = Ivars { url: url.clone(), started: Cell::new(false), loaded: tx, printed: RefCell::default() };
            let guard: Retained<Guard> = msg_send![super(Guard::alloc(main).set_ivars(ivars)), init];
            view.setNavigationDelegate(Some(ProtocolObject::from_ref(&*guard)));
            GUARDS.with_borrow_mut(|g| g.insert(label, guard));
            if let Some(w) = view.window() {
                // WebKit stops timers and animation frames in windows that are not on screen,
                // which leaves charts blank. A fully transparent window at the back counts as
                // visible, but shows nothing and never takes focus or clicks. It also has to
                // count when other windows cover it, on another space, and with the app hidden.
                if view.respondsToSelector(sel!(_setWindowOcclusionDetectionEnabled:)) {
                    let _: () = msg_send![view, _setWindowOcclusionDetectionEnabled: Bool::NO];
                }
                w.setCanHide(false);
                w.setAlphaValue(0.0);
                w.setIgnoresMouseEvents(true);
                w.setExcludedFromWindowsMenu(true);
                w.setCollectionBehavior(NSWindowCollectionBehavior::CanJoinAllSpaces | NSWindowCollectionBehavior::Transient | NSWindowCollectionBehavior::IgnoresCycle);
                w.orderBack(None);
            }
            if let Some(url) = NSURL::URLWithString(&NSString::from_str(&url)) {
                view.loadRequest(&NSURLRequest::requestWithURL(&url));
            }
        })?;
        match tokio::time::timeout(LOAD, rx.recv()).await {
            Ok(r) => r.unwrap_or_else(|| Err("The page was closed before it was rendered.".into())),
            Err(_) => on_view(window, |view, _| unsafe { view.stopLoading() }),
        }
    }

    pub fn close(window: &WebviewWindow) {
        let (app, label) = (window.app_handle().clone(), window.label().to_owned());
        let _ = on_view(window, move |view, _| {
            GUARDS.with_borrow_mut(|g| g.remove(&label));
            // The window system (tao) tells windows apart by address and reports a closed one
            // with a delay. A new window at the same address would be removed in its place, so
            // the old one stays allocated until the app has forgotten it.
            if let Some(w) = view.window() {
                CLOSED.with_borrow_mut(|c| c.insert(label.clone(), w));
            }
            // A page stuck in a script would keep a processor busy long after its window is
            // gone. No other view shares the process, because each has its own data store.
            if view.respondsToSelector(sel!(_killWebContentProcessAndResetState)) {
                let _: () = unsafe { msg_send![view, _killWebContentProcessAndResetState] };
            }
            tauri::async_runtime::spawn(async move {
                while app.get_webview_window(&label).is_some() {
                    tokio::time::sleep(Duration::from_millis(50)).await;
                }
                let _ = app.run_on_main_thread(move || drop(CLOSED.with_borrow_mut(|c| c.remove(&label))));
            });
        });
    }

    /// Runs a function body in a world of its own, where the page cannot replace built-ins.
    pub async fn script(window: &WebviewWindow, body: &'static str) -> Reply<String> {
        let (tx, rx) = once();
        on_view(window, move |view, main| unsafe {
            let done = RcBlock::new(move |value: *mut AnyObject, e: *mut NSError| {
                tx(value.as_ref().and_then(|v| v.downcast_ref::<NSString>()).map(|s| s.to_string()).ok_or_else(|| message(e)))
            });
            let world = WKContentWorld::worldWithName(&NSString::from_str("canvas"), main);
            view.callAsyncJavaScript_arguments_inFrame_inContentWorld_completionHandler(&NSString::from_str(body), None, None, &world, Some(&done));
        })?;
        wait(rx).await
    }

    /// Resizes the view while `100vh` keeps meaning `viewport`.
    pub async fn resize(window: &WebviewWindow, width: f64, height: f64, viewport: f64) -> Reply<()> {
        on_view(window, move |view, _| unsafe {
            // No public API for this on macOS. Without it, pages using `vh` go through PDF.
            if view.respondsToSelector(sel!(_setViewportSizeForCSSViewportUnits:)) {
                let _: () = msg_send![view, _setViewportSizeForCSSViewportUnits: NSSize::new(width, viewport)];
            }
            if let Some(w) = view.window() {
                w.setContentSize(NSSize::new(width, height));
            }
            view.setFrameSize(NSSize::new(width, height));
        })
    }

    pub async fn draw(window: &WebviewWindow, band: Band, pdf: Option<&[u8]>) -> Reply<Vec<u8>> {
        if let Some(pdf) = pdf {
            return draw_pdf(pdf, band);
        }
        let (tx, rx) = once();
        on_view(window, move |view, main| unsafe {
            let config = WKSnapshotConfiguration::new(main);
            let backing = view.window().map_or(1.0, |w| w.backingScaleFactor());
            let (columns, rows, ratio, size) = band.request(backing);
            config.setRect(NSRect::new(NSPoint::new(0.0, f64::from(band.top)), NSSize::new(columns, rows)));
            config.setSnapshotWidth(Some(&NSNumber::new_f64(columns * ratio)));
            let done = RcBlock::new(move |image: *mut NSImage, e: *mut NSError| {
                tx(image.as_ref().ok_or_else(|| message(e)).and_then(|image| {
                    let image = image.CGImageForProposedRect_context_hints(std::ptr::null_mut(), None, None).ok_or("The page could not be drawn.")?;
                    bitmap(band, |context| {
                        // Bitmaps start at the bottom; the strip hangs from the top.
                        let corner = NSPoint::new(0.0, f64::from(band.out_h) - size.1);
                        CGContext::draw_image(Some(context), NSRect::new(corner, NSSize::new(size.0, size.1)), Some(&image));
                    })
                }))
            });
            view.takeSnapshotWithConfiguration_completionHandler(Some(&config), &done);
        })?;
        wait(rx).await
    }

    fn draw_pdf(pdf: &[u8], band: Band) -> Reply<Vec<u8>> {
        let data = NSData::with_bytes(pdf);
        // NSData and CFData are the same object.
        let provider = CGDataProvider::with_cf_data(Some(unsafe { &*Retained::as_ptr(&data).cast() }));
        let document = CGPDFDocument::with_provider(provider.as_deref()).ok_or("The page could not be drawn.")?;
        let page = CGPDFDocument::page(Some(&document), 1).ok_or("The page could not be drawn.")?;
        let height = CGPDFPage::box_rect(Some(&page), CGPDFBox::MediaBox).size.height;
        bitmap(band, |context| {
            CGContext::scale_ctm(Some(context), band.drawn_width() / f64::from(band.columns), f64::from(band.out_h) / f64::from(band.rows));
            CGContext::translate_ctm(Some(context), 0.0, f64::from(band.top + band.rows) - height);
            CGContext::draw_pdf_page(Some(context), Some(&page));
        })
    }

    /// Runs `paint` on a white sRGB bitmap and returns its RGB rows.
    fn bitmap(band: Band, paint: impl FnOnce(&CGContext)) -> Reply<Vec<u8>> {
        let (w, h) = (band.out_w as usize, band.out_h as usize);
        let mut data = vec![255u8; w * h * 4];
        let space = CGColorSpace::with_name(Some(unsafe { kCGColorSpaceSRGB }));
        let context = unsafe { CGBitmapContextCreate(data.as_mut_ptr().cast(), w, h, 8, w * 4, space.as_deref(), CGImageAlphaInfo::NoneSkipLast.0) };
        let context = context.ok_or("There is not enough memory for this image.")?;
        CGContext::set_interpolation_quality(Some(&context), CGInterpolationQuality::High);
        paint(&context);
        drop(context);
        Ok(data.chunks_exact(4).flat_map(|p| [p[0], p[1], p[2]]).collect())
    }

    pub async fn pdf_page(window: &WebviewWindow, width: f64, height: f64) -> Reply<Vec<u8>> {
        let (tx, rx) = once();
        on_view(window, move |view, main| unsafe {
            let config = WKPDFConfiguration::new(main);
            config.setRect(NSRect::new(NSPoint::ZERO, NSSize::new(width, height)));
            let done = RcBlock::new(move |data: *mut NSData, e: *mut NSError| tx(data.as_ref().map(|d| d.to_vec()).ok_or_else(|| message(e))));
            view.createPDFWithConfiguration_completionHandler(Some(&config), &done);
        })?;
        wait(rx).await
    }

    /// Prints without any dialog. WebKit moves lines that do not fit to the next page.
    pub async fn pdf_paged(window: &WebviewWindow) -> Reply<Vec<u8>> {
        // AppKit keeps the current print operation in a global.
        static PRINTER: Mutex<()> = Mutex::const_new(());
        let _printer = PRINTER.lock().await;
        let path = std::env::temp_dir().join(format!("canvas-{}.pdf", window.label()));
        let (tx, rx) = once();
        let (label, target) = (window.label().to_owned(), path.clone());
        on_view(window, move |view, _| unsafe {
            let info = NSPrintInfo::new();
            info.setPaperSize(A4);
            info.setTopMargin(MARGIN);
            info.setBottomMargin(MARGIN);
            info.setLeftMargin(MARGIN);
            info.setRightMargin(MARGIN);
            info.setHorizontallyCentered(false);
            info.setVerticallyCentered(false);
            // Zoom rather than the print scale, which shrinks the text but not the line width.
            view.setPageZoom(POINTS);
            info.setJobDisposition(NSPrintSaveJob);
            info.dictionary().insert(NSPrintJobSavingURL, &*NSURL::fileURLWithPath(&NSString::from_str(&target.to_string_lossy())));
            let operation = view.printOperationWithPrintInfo(&info);
            operation.setShowsPrintPanel(false);
            operation.setShowsProgressPanel(false);
            if let Some(v) = operation.view() {
                v.setFrame(NSRect::new(NSPoint::ZERO, A4));
            }
            let guard = GUARDS.with_borrow(|g| g.get(&label).cloned());
            if let (Some(guard), Some(w)) = (guard, view.window()) {
                guard.ivars().printed.replace(Some(Box::new(move |ok| tx(if ok { Ok(()) } else { Err("The page could not be printed.".into()) }))));
                operation.runOperationModalForWindow_delegate_didRunSelector_contextInfo(&w, Some(&guard), Some(sel!(printOperationDidRun:success:contextInfo:)), std::ptr::null_mut());
            }
        })?;
        let printed = wait(rx).await;
        let data = std::fs::read(&path);
        let _ = std::fs::remove_file(&path);
        printed?;
        data.map_err(|e| format!("The page could not be printed: {e}"))
    }
}

/// Drives WebView2 through the DevTools protocol. Written from the documentation and not yet
/// compiled or run: https://chromedevtools.github.io/devtools-protocol/
#[cfg(windows)]
mod platform {
    use super::*;
    pub use super::new_window as open;
    use base64::Engine;
    use serde_json::{json, Value};
    use std::time::Instant;
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use windows::core::HSTRING;

    const INCH: f64 = 96.0;

    async fn call(window: &WebviewWindow, method: &'static str, params: Value) -> Reply<Value> {
        let (tx, rx) = once();
        window.with_webview(move |w| unsafe {
            if let Ok(view) = w.controller().CoreWebView2() {
                let done = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |result, json| {
                    tx(result.map(|()| json).map_err(|e| format!("The page could not be rendered: {e}")));
                    Ok(())
                }));
                let _ = view.CallDevToolsProtocolMethod(&HSTRING::from(method), &HSTRING::from(params.to_string()), &done);
            }
        }).map_err(|e| e.to_string())?;
        serde_json::from_str(&wait(rx).await?).map_err(|e| e.to_string())
    }

    async fn data(window: &WebviewWindow, method: &'static str, params: Value) -> Reply<Vec<u8>> {
        let reply = call(window, method, params).await?;
        base64::engine::general_purpose::STANDARD.decode(reply["data"].as_str().unwrap_or_default()).map_err(|e| e.to_string())
    }

    pub async fn load(window: &WebviewWindow, url: &str) -> Reply<()> {
        // A hidden web view does not draw. The window around it stays hidden.
        window.with_webview(|w| { let _ = unsafe { w.controller().SetIsVisible(true) }; }).map_err(|e| e.to_string())?;
        let size = window.inner_size().map_err(|e| e.to_string())?.to_logical::<f64>(window.scale_factor().map_err(|e| e.to_string())?);
        call(window, "Emulation.setDeviceMetricsOverride", json!({ "width": size.width.round(), "height": size.height.round(), "deviceScaleFactor": 1, "mobile": false })).await?;
        call(window, "Emulation.setEmulatedMedia", json!({ "features": [{ "name": "prefers-color-scheme", "value": "light" }] })).await?;
        window.navigate(url.parse().map_err(|_| "Bad address")?).map_err(|e| e.to_string())?;
        let start = Instant::now();
        while start.elapsed() < LOAD {
            let state = call(window, "Runtime.evaluate", json!({ "expression": "location.href + ' ' + document.readyState", "returnByValue": true })).await?;
            if state["result"]["value"] == format!("{url} complete") {
                return Ok(());
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        call(window, "Page.stopLoading", json!({})).await.map(drop)
    }

    pub fn close(_window: &WebviewWindow) {}

    pub async fn script(window: &WebviewWindow, body: &'static str) -> Reply<String> {
        let reply = call(window, "Runtime.evaluate", json!({ "expression": format!("(async()=>{{{body}}})()"), "awaitPromise": true, "returnByValue": true })).await?;
        reply["result"]["value"].as_str().map(str::to_owned).ok_or("The page could not be measured.".into())
    }

    /// Not needed: `captureBeyondViewport` draws what is outside the view.
    pub async fn resize(_window: &WebviewWindow, _width: f64, _height: f64, _viewport: f64) -> Reply<()> {
        Ok(())
    }

    pub async fn draw(window: &WebviewWindow, band: Band, _pdf: Option<&[u8]>) -> Reply<Vec<u8>> {
        let clip = json!({ "x": 0, "y": band.top, "width": band.columns, "height": band.rows, "scale": band.scale });
        let bytes = data(window, "Page.captureScreenshot", json!({ "format": "png", "captureBeyondViewport": true, "clip": clip })).await?;
        let mut decoder = png::Decoder::new(bytes.as_slice());
        decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
        let mut reader = decoder.read_info().map_err(|e| e.to_string())?;
        let mut pixels = vec![0; reader.output_buffer_size()];
        let info = reader.next_frame(&mut pixels).map_err(|e| e.to_string())?;
        let (channels, w, h) = (info.color_type.samples(), info.width as usize, info.height as usize);
        if channels < 3 {
            return Err("The page could not be drawn.".into());
        }
        // The browser rounds the size its own way, so take exactly the rows and columns asked for.
        let mut rgb = vec![255; band.out_w as usize * band.out_h as usize * 3];
        for y in 0..h.min(band.out_h as usize) {
            for x in 0..w.min(band.out_w as usize) {
                let (from, to) = ((y * w + x) * channels, (y * band.out_w as usize + x) * 3);
                rgb[to..to + 3].copy_from_slice(&pixels[from..from + 3]);
            }
        }
        Ok(rgb)
    }

    pub async fn pdf_page(window: &WebviewWindow, width: f64, height: f64) -> Reply<Vec<u8>> {
        let size = json!({ "printBackground": true, "paperWidth": width / INCH, "paperHeight": height / INCH, "marginTop": 0, "marginBottom": 0, "marginLeft": 0, "marginRight": 0, "pageRanges": "1" });
        data(window, "Page.printToPDF", size).await
    }

    pub async fn pdf_paged(window: &WebviewWindow) -> Reply<Vec<u8>> {
        let a4 = json!({ "printBackground": true, "paperWidth": 8.27, "paperHeight": 11.69, "marginTop": 0.55, "marginBottom": 0.55, "marginLeft": 0.55, "marginRight": 0.55 });
        data(window, "Page.printToPDF", a4).await
    }
}

/// WebKitGTK can print to a file and take snapshots, but nobody has written or tried that here.
#[cfg(not(any(target_os = "macos", windows)))]
mod platform {
    use super::*;

    const MISSING: &str = "Exporting HTML pages is not available on this system yet.";

    pub fn open(_app: &AppHandle, _label: &str, _width: f64, _height: f64) -> Reply<WebviewWindow> { Err(MISSING.into()) }
    pub async fn load(_window: &WebviewWindow, _url: &str) -> Reply<()> { Err(MISSING.into()) }
    pub fn close(_window: &WebviewWindow) {}
    pub async fn script(_window: &WebviewWindow, _body: &'static str) -> Reply<String> { Err(MISSING.into()) }
    pub async fn resize(_window: &WebviewWindow, _width: f64, _height: f64, _viewport: f64) -> Reply<()> { Err(MISSING.into()) }
    pub async fn draw(_window: &WebviewWindow, _band: Band, _pdf: Option<&[u8]>) -> Reply<Vec<u8>> { Err(MISSING.into()) }
    pub async fn pdf_page(_window: &WebviewWindow, _width: f64, _height: f64) -> Reply<Vec<u8>> { Err(MISSING.into()) }
    pub async fn pdf_paged(_window: &WebviewWindow) -> Reply<Vec<u8>> { Err(MISSING.into()) }
}
