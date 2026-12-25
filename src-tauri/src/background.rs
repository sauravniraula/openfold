//! "Always running": starts at login without a window, and closing the window hides it, so the MCP server stays available.

use resvg::{tiny_skia, usvg};
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use tauri::image::Image;
use tauri::menu::{MenuBuilder, MenuItemBuilder};
use tauri::plugin::TauriPlugin;
use tauri::tray::TrayIconBuilder;
use tauri::{AppHandle, Manager, Wry};
use tauri_plugin_autostart::ManagerExt;

/// Passed by the login item, so a start at login can be told from a start by the user.
pub const ARG: &str = "--background";
const TRAY: &str = "always-running";

/// The brand mark in one colour, as macOS menu bar icons need. Drawn on 18 units, shown at 18 points.
const ICON: &str = include_str!("../../build/mark.svg");
const ICON_SIZE: u32 = 36;

pub fn plugin() -> TauriPlugin<Wry> {
    tauri_plugin_autostart::Builder::new().arg(ARG).build()
}

/// Exists while the option is on. Holds the program path, so a moved app can renew its login item.
fn flag(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(crate::data_dir(app)?.join("always-running"))
}

pub fn always_on(app: &AppHandle) -> bool {
    flag(app).is_ok_and(|f| f.exists())
}

pub fn set_always_on(app: &AppHandle, on: bool) -> Result<(), String> {
    let (flag, login) = (flag(app)?, app.autolaunch());
    if on {
        let turned_on = register(app).and_then(|()| add_tray(app));
        if turned_on.is_err() {
            let _ = std::fs::remove_file(&flag);
            let _ = login.disable();
        }
        return turned_on;
    }
    login.disable().map_err(|e| format!("The login item could not be removed: {e}"))?;
    if flag.exists() {
        std::fs::remove_file(&flag).map_err(|e| crate::files::explain(&e))?;
    }
    if let Some(tray) = app.remove_tray_by_id(TRAY) {
        let _ = tray.set_visible(false);
    }
    // Without the menu bar icon a hidden window could not be reached any more.
    if app.get_webview_window("main").is_some_and(|w| !w.is_visible().unwrap_or(true)) {
        show(app);
    }
    Ok(())
}

fn program() -> String {
    std::env::current_exe().unwrap_or_default().to_string_lossy().into_owned()
}

fn register(app: &AppHandle) -> Result<(), String> {
    let flag = flag(app)?;
    app.autolaunch().enable().map_err(|e| format!("The login item could not be added: {e}"))?;
    let dir = flag.parent().unwrap_or(&flag);
    std::fs::create_dir_all(dir).and_then(|()| std::fs::write(&flag, program())).map_err(|e| crate::files::explain(&e))
}

/// Restores the option at start. Returns false when a login start should end at once because the option is off.
pub fn start(app: &AppHandle, at_login: bool) -> bool {
    if !always_on(app) {
        if at_login {
            let _ = app.autolaunch().disable();
        }
        return !at_login;
    }
    // A login item the user removed in the system settings stays removed; one for an old location is renewed.
    let moved = flag(app).ok().and_then(|f| std::fs::read_to_string(f).ok()).is_some_and(|p| p != program());
    let renamed = crate::renamed::drop_login_item(app);
    if renamed || moved && app.autolaunch().is_enabled().unwrap_or(false) {
        let _ = register(app);
    }
    if add_tray(app).is_err() {
        // Never run invisibly without a way back.
        show(app);
    }
    if at_login {
        keep_awake(app, true);
    }
    true
}

fn add_tray(app: &AppHandle) -> Result<(), String> {
    if app.tray_by_id(TRAY).is_some() {
        return Ok(());
    }
    let build = |app: &AppHandle| -> tauri::Result<()> {
        let name = &app.package_info().name;
        let menu = MenuBuilder::new(app)
            .items(&[&MenuItemBuilder::with_id("show", format!("Open {name}")).build(app)?, &MenuItemBuilder::with_id("quit", format!("Quit {name}")).build(app)?])
            .build()?;
        let icon = if cfg!(target_os = "macos") { template_icon() } else { app.default_window_icon().cloned() };
        let mut tray = TrayIconBuilder::with_id(TRAY).tooltip(name).menu(&menu);
        if let Some(icon) = icon {
            tray = tray.icon_templated(icon);
        }
        tray.build(app).map(|_| ())
    };
    // Menu bar icons have to be made on the main thread. Runs directly when already there.
    let (tx, rx) = std::sync::mpsc::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || drop(tx.send(build(&handle).map_err(|e| e.to_string())))).map_err(|e| e.to_string())?;
    rx.recv().map_err(|e| e.to_string())?.map_err(|e| format!("The menu bar icon could not be added: {e}"))
}

fn template_icon() -> Option<Image<'static>> {
    let tree = usvg::Tree::from_str(ICON, &usvg::Options::default()).ok()?;
    let mut map = tiny_skia::Pixmap::new(ICON_SIZE, ICON_SIZE)?;
    let scale = ICON_SIZE as f32 / tree.size().width();
    resvg::render(&tree, tiny_skia::Transform::from_scale(scale, scale), &mut map.as_mut());
    Some(Image::new_owned(map.take(), ICON_SIZE, ICON_SIZE))
}

/// Puts the window away while the page keeps running, with every tab and unsaved change in it.
pub fn hide(app: &AppHandle) {
    let Some(window) = app.get_webview_window("main") else { return };
    if window.is_fullscreen().unwrap_or(false) {
        // Hiding a full-screen window leaves an empty space behind on macOS, so it leaves full screen first.
        HIDE_AFTER_FULLSCREEN.store(true, SeqCst);
        let _ = window.set_fullscreen(false);
        return;
    }
    let _ = window.hide();
    #[cfg(target_os = "macos")]
    {
        // Gives the focus back to the previous app, which only hiding the whole app does.
        let _ = app.hide();
        let _ = app.set_activation_policy(tauri::ActivationPolicy::Accessory);
    }
    keep_awake(app, true);
}

static HIDE_AFTER_FULLSCREEN: AtomicBool = AtomicBool::new(false);

pub fn left_fullscreen(app: &AppHandle) {
    if HIDE_AFTER_FULLSCREEN.swap(false, SeqCst) {
        hide(app);
    }
}

/// Brings the one window back to the front.
pub fn show(app: &AppHandle) {
    let quiet = crate::hidden_for_tests();
    #[cfg(target_os = "macos")]
    if !quiet {
        let _ = app.set_activation_policy(tauri::ActivationPolicy::Regular);
        let _ = app.show();
    }
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.show();
        if !quiet {
            let _ = window.unminimize();
            let _ = window.set_focus();
        }
    }
    keep_awake(app, false);
}

/// macOS naps apps that show no window, and WebKit slows the timers of hidden pages on top of that whatever
/// `backgroundThrottling` says. Either would hold up MCP calls for up to half a minute.
#[cfg(target_os = "macos")]
fn keep_awake(app: &AppHandle, on: bool) {
    use objc2::{msg_send, rc::Retained, runtime::ProtocolObject, sel};
    use objc2_foundation::{NSActivityOptions, NSObjectProtocol, NSProcessInfo, NSString};
    use objc2_web_kit::WKWebView;
    use std::cell::RefCell;
    type Activity = Retained<ProtocolObject<dyn NSObjectProtocol>>;
    thread_local!(static ACTIVITY: RefCell<Option<Activity>> = const { RefCell::new(None) });
    let _ = app.run_on_main_thread(move || {
        ACTIVITY.with_borrow_mut(|held| {
            let info = NSProcessInfo::processInfo();
            if on && held.is_none() {
                // The computer may still sleep as usual.
                let options = NSActivityOptions::UserInitiatedAllowingIdleSystemSleep;
                *held = Some(info.beginActivityWithOptions_reason(options, &NSString::from_str("MCP server")));
            } else if let Some(activity) = held.take_if(|_| !on) {
                unsafe { info.endActivity(&activity) };
            }
        })
    });
    let Some(window) = app.get_webview_window("main") else { return };
    let _ = window.with_webview(move |view| unsafe {
        let preferences = (*view.inner().cast::<WKWebView>()).configuration().preferences();
        // Not public API, so each one is only used where it exists.
        if preferences.respondsToSelector(sel!(_setHiddenPageDOMTimerThrottlingEnabled:)) {
            let _: () = msg_send![&*preferences, _setHiddenPageDOMTimerThrottlingEnabled: !on];
        }
        if preferences.respondsToSelector(sel!(_setPageVisibilityBasedProcessSuppressionEnabled:)) {
            let _: () = msg_send![&*preferences, _setPageVisibilityBasedProcessSuppressionEnabled: !on];
        }
    });
}

#[cfg(not(target_os = "macos"))]
fn keep_awake(_: &AppHandle, _: bool) {}

#[cfg(test)]
mod tests {
    #[test]
    fn menu_bar_icon_has_shapes_and_clear_corners() {
        let icon = super::template_icon().unwrap();
        let alpha = |x: usize, y: usize| icon.rgba()[(y * super::ICON_SIZE as usize + x) * 4 + 3];
        assert_eq!((alpha(0, 0), alpha(8, 26), alpha(26, 12)), (0, 255, 0));
    }
}
