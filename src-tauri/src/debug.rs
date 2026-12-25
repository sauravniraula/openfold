//! Lets tests script the running app. Compiled into debug builds only, and silent unless OPENPLEAT_DEBUG_PORT is set.
//!
//! - `OPENPLEAT_HIDDEN=1` keeps the window off the screen and the app out of the Dock.
//! - `OPENPLEAT_DATA_DIR` moves the app's settings, and makes the copy independent of other running copies.
//! - `OPENPLEAT_DEBUG_PORT` listens on 127.0.0.1 for one JSON request per line; see `handle`.

use serde_json::{json, Value};
use std::hash::{DefaultHasher, Hash, Hasher};
use std::io::{BufRead, BufReader, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::mpsc::channel;
use std::sync::Mutex;
use std::time::Duration;
use tauri::{AppHandle, Context, Manager, Wry};

pub fn prepare(context: &mut Context<Wry>) {
    let config = context.config_mut();
    if let Some(dir) = std::env::var_os("OPENPLEAT_DATA_DIR") {
        let mut hash = DefaultHasher::new();
        dir.hash(&mut hash);
        config.identifier = format!("{}.test{:x}", config.identifier, hash.finish());
    }
    if crate::hidden_for_tests() {
        for w in &mut config.app.windows {
            (w.x, w.y, w.focus) = (Some(-20_000.0), Some(-20_000.0), false);
            // Keeps what the page stores apart from the user's. One fixed store, so runs leave nothing behind each time.
            w.profile_identifier = Some([0xca; 16]);
        }
    }
}

static CHOSEN: Mutex<Vec<PathBuf>> = Mutex::new(vec![]);

/// Replaces what a file dialog returned in hidden test runs, so a test can never touch the user's own folders.
pub fn chosen(picked: Vec<PathBuf>) -> Vec<PathBuf> {
    if crate::hidden_for_tests() { std::mem::take(&mut CHOSEN.lock().unwrap()) } else { picked }
}

pub fn start(app: &AppHandle) {
    let Some(port) = std::env::var("OPENPLEAT_DEBUG_PORT").ok().and_then(|p| p.parse::<u16>().ok()) else { return };
    let listener = TcpListener::bind(("127.0.0.1", port)).expect("the debug port is in use");
    let app = app.clone();
    std::thread::spawn(move || {
        for stream in listener.incoming().flatten() {
            let app = app.clone();
            std::thread::spawn(move || serve(&app, stream));
        }
    });
}

fn serve(app: &AppHandle, stream: TcpStream) -> Option<()> {
    let mut out = stream.try_clone().ok()?;
    for line in BufReader::new(stream).lines() {
        let request: Value = serde_json::from_str(&line.ok()?).ok()?;
        let reply = handle(app, request).unwrap_or_else(|e| json!({ "error": e }));
        writeln!(out, "{reply}").ok()?;
    }
    Some(())
}

fn handle(app: &AppHandle, request: Value) -> Result<Value, String> {
    let window = app.get_webview_window("main").ok_or("no window")?;
    if request["op"] == "eval" {
        let (tx, rx) = channel();
        let js = request["js"].as_str().unwrap_or_default();
        window.eval_with_callback(js, move |v| drop(tx.send(v))).map_err(|e| e.to_string())?;
        let value = rx.recv_timeout(Duration::from_secs(20)).map_err(|e| e.to_string())?;
        return Ok(json!({ "value": serde_json::from_str::<Value>(&value).unwrap_or(Value::Null) }));
    }
    if request["op"] == "ready" {
        return Ok(json!({ "ready": app.state::<crate::AppState>().is_ready() }));
    }
    if request["op"] == "always" {
        crate::background::set_always_on(app, request["on"] == true)?;
        return Ok(json!({ "on": crate::background::always_on(app) }));
    }
    #[cfg(target_os = "macos")]
    {
        let (tx, rx) = channel();
        window.with_webview(move |view| mac::handle(&view, &request, tx)).map_err(|e| e.to_string())?;
        rx.recv_timeout(Duration::from_secs(20)).map_err(|e| e.to_string())
    }
    #[cfg(not(target_os = "macos"))]
    Err("only eval works on this system".into())
}

#[cfg(target_os = "macos")]
mod mac {
    use objc2::rc::{Allocated, Retained};
    use objc2::runtime::ProtocolObject;
    use objc2::{define_class, msg_send, AnyThread, DefinedClass, MainThreadMarker, Message};
    use objc2_app_kit::*;
    use objc2_foundation::*;
    use objc2_web_kit::WKWebView;
    use serde_json::{json, Value};
    use std::sync::mpsc::Sender;

    struct Drag {
        board: Retained<NSPasteboard>,
        at: NSPoint,
    }

    define_class!(
        /// Stands in for a drag from Finder.
        #[unsafe(super(NSObject))]
        #[ivars = Drag]
        struct FakeDrag;

        impl FakeDrag {
            #[unsafe(method_id(draggingPasteboard))]
            fn board(&self) -> Retained<NSPasteboard> {
                self.ivars().board.clone()
            }
            #[unsafe(method(draggingLocation))]
            fn at(&self) -> NSPoint {
                self.ivars().at
            }
        }
    );

    fn views(view: &NSView, found: &mut Vec<Retained<NSView>>) {
        for v in view.subviews() {
            views(&v, found);
            found.push(v);
        }
    }

    fn texts(window: &NSWindow) -> (Vec<Retained<NSButton>>, Vec<String>) {
        let mut all = vec![];
        if let Some(v) = window.contentView() {
            views(&v, &mut all);
        }
        let labels = all.iter().filter_map(|v| v.downcast_ref::<NSTextField>()).map(|t| t.stringValue().to_string()).filter(|s| !s.is_empty()).collect();
        (all.iter().filter_map(|v| v.clone().downcast::<NSButton>().ok()).filter(|b| !b.title().is_empty()).collect(), labels)
    }

    fn menu_item(menu: &NSMenu, title: &str) -> Option<(Retained<NSMenu>, Retained<NSMenuItem>)> {
        menu.update();
        for item in menu.itemArray() {
            if item.title().to_string() == title && !item.hasSubmenu() {
                return Some((menu.retain(), item));
            }
            if let Some(found) = item.submenu().and_then(|m| menu_item(&m, title)) {
                return Some(found);
            }
        }
        None
    }

    fn save(rep: Option<&NSBitmapImageRep>, path: &str) -> Value {
        let data = rep.and_then(|r| unsafe { r.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new()) });
        json!(data.is_some_and(|d| d.writeToFile_atomically(&NSString::from_str(path), true)))
    }

    /// `key` {chars, code, cmd, shift}, `menu` {title}, `info`, `sheet` {button} or {paths}, `close`,
    /// `terminate`, `drop` {paths, x, y}, `focus`, `page` (its process), `shot` {path}, `frame` {path}.
    pub fn handle(view: &tauri::webview::PlatformWebview, r: &Value, tx: Sender<Value>) {
        let mtm = MainThreadMarker::new().unwrap();
        let app = NSApplication::sharedApplication(mtm);
        let web: &WKWebView = unsafe { &*view.inner().cast() };
        let window: &NSWindow = unsafe { &*view.ns_window().cast() };
        let text = |k: &str| r[k].as_str().unwrap_or_default().to_owned();
        let number = |k: &str| r[k].as_f64().unwrap_or_default();
        // Everything below can start nested event handling, so answer first where that matters.
        let ok = json!({ "ok": true });
        let reply = match text("op").as_str() {
            "key" => {
                let _ = tx.send(ok);
                let mut flags = NSEventModifierFlags::empty();
                flags.set(NSEventModifierFlags::Command, r["cmd"] == true);
                flags.set(NSEventModifierFlags::Shift, r["shift"] == true);
                let chars = NSString::from_str(&text("chars"));
                for kind in [NSEventType::KeyDown, NSEventType::KeyUp] {
                    let time = NSProcessInfo::processInfo().systemUptime();
                    let event = NSEvent::keyEventWithType_location_modifierFlags_timestamp_windowNumber_context_characters_charactersIgnoringModifiers_isARepeat_keyCode(
                        kind, NSPoint::ZERO, flags, time, window.windowNumber(), None, &chars, &chars, false, number("code") as u16,
                    );
                    let Some(event) = event else { continue };
                    // What NSApplication does for the key window, which this one is not while hidden.
                    let shortcut = kind == NSEventType::KeyDown && r["cmd"] == true;
                    if !shortcut {
                        window.sendEvent(&event);
                    } else if !window.performKeyEquivalent(&event) {
                        app.mainMenu().map(|m| m.performKeyEquivalent(&event));
                    }
                }
                return;
            }
            "focus" => json!({ "ok": window.makeFirstResponder(Some(web)) }),
            "page" => {
                let pid: i32 = unsafe { msg_send![web, _webProcessIdentifier] };
                json!({ "pid": pid })
            }
            "menu" => match app.mainMenu().and_then(|m| menu_item(&m, &text("title"))) {
                Some((menu, item)) => {
                    let enabled = item.isEnabled();
                    let _ = tx.send(json!({ "enabled": enabled, "checked": item.state() == NSControlStateValueOn }));
                    if enabled && r["check"] != true {
                        menu.performActionForItemAtIndex(menu.indexOfItem(&item));
                    }
                    return;
                }
                None => json!({ "error": "no such menu item" }),
            },
            "info" => {
                let sheet = window.attachedSheet().map(|s| {
                    let (buttons, labels) = texts(&s);
                    json!({ "class": s.class().name().to_string_lossy(), "buttons": buttons.iter().map(|b| b.title().to_string()).collect::<Vec<_>>(), "labels": labels })
                });
                let policy = app.activationPolicy();
                let window_buttons = [NSWindowButton::CloseButton, NSWindowButton::ZoomButton].map(|b| {
                    window.standardWindowButton(b).map(|b| {
                        let f = b.convertRect_toView(b.bounds(), None);
                        [f.origin.x, window.frame().size.height - f.origin.y - f.size.height, f.size.width, f.size.height]
                    })
                });
                json!({
                    "visible": window.isVisible(), "sheet": sheet, "active": app.isActive(), "dock": policy == NSApplicationActivationPolicy::Regular,
                    "tray": app.windows().iter().filter(|w| w.isVisible() && w.class().name().to_bytes() == b"NSStatusBarWindow").count(),
                    "seen": window.occlusionState().contains(NSWindowOcclusionState::Visible), "buttons": window_buttons,
                    "appearance": window.effectiveAppearance().name().to_string(), "follows": app.appearance().is_none(),
                })
            }
            "sheet" => match window.attachedSheet() {
                None => json!({ "error": "no sheet" }),
                Some(sheet) => {
                    if let Some(panel) = sheet.downcast_ref::<NSSavePanel>() {
                        if r["button"] == "Cancel" {
                            let _ = tx.send(ok);
                            unsafe { panel.cancel(None) };
                            return;
                        }
                        // The panel lives in another process and ignores a folder set this late, so `chosen` carries the answer.
                        let paths = r["paths"].as_array().into_iter().flatten().filter_map(|p| p.as_str()).map(Into::into).collect();
                        *super::CHOSEN.lock().unwrap() = paths;
                        let _ = tx.send(ok);
                        window.endSheet_returnCode(&sheet, NSModalResponseOK);
                        return;
                    }
                    match texts(&sheet).0.iter().find(|b| b.title().to_string() == text("button")) {
                        Some(button) => {
                            let _ = tx.send(ok);
                            unsafe { button.performClick(None) };
                            return;
                        }
                        None => json!({ "error": "no such button" }),
                    }
                }
            },
            "close" => {
                let _ = tx.send(ok);
                window.performClose(None);
                return;
            }
            "terminate" => {
                let _ = tx.send(ok);
                app.terminate(None);
                return;
            }
            "drop" => {
                let urls: Vec<_> = r["paths"].as_array().into_iter().flatten().filter_map(|p| p.as_str())
                    .map(|p| ProtocolObject::from_retained(NSURL::fileURLWithPath(&NSString::from_str(p)))).collect();
                // A private pasteboard: the user's clipboard is not touched.
                let board = NSPasteboard::pasteboardWithUniqueName();
                board.clearContents();
                board.writeObjects(&NSArray::from_retained_slice(&urls));
                let at = NSPoint::new(number("x"), web.frame().size.height - number("y"));
                let drag: Allocated<FakeDrag> = FakeDrag::alloc();
                let drag: Retained<FakeDrag> = unsafe { msg_send![super(drag.set_ivars(Drag { board, at })), init] };
                let done: bool = unsafe { msg_send![web, performDragOperation: &*drag] };
                json!({ "ok": done })
            }
            "frame" => {
                let view = window.contentView().and_then(|v| unsafe { v.superview() });
                let rep = view.and_then(|v| {
                    let rep = v.bitmapImageRepForCachingDisplayInRect(v.bounds())?;
                    v.cacheDisplayInRect_toBitmapImageRep(v.bounds(), &rep);
                    Some(rep)
                });
                json!({ "ok": save(rep.as_deref(), &text("path")) })
            }
            "shot" => {
                let path = text("path");
                let block = block2::RcBlock::new(move |image: *mut NSImage, _: *mut NSError| {
                    let tiff = unsafe { image.as_ref() }.and_then(|i| i.TIFFRepresentation());
                    let rep = tiff.and_then(|t| NSBitmapImageRep::imageRepWithData(&t));
                    let _ = tx.send(json!({ "ok": save(rep.as_deref(), &path) }));
                });
                unsafe { web.takeSnapshotWithConfiguration_completionHandler(None, &block) };
                return;
            }
            _ => json!({ "error": "unknown op" }),
        };
        let _ = tx.send(reply);
    }
}
