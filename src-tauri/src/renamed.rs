//! The app was called Openfold up to version 0.2.0. The first start under the new name takes over what it kept:
//! the library, settings, fonts, connected apps and the login item.

use crate::{data_dir, hidden_for_tests, recent};
use std::path::{Path, PathBuf};
use std::{fs, io};
use tauri::plugin::TauriPlugin;
use tauri::{AppHandle, Manager, Wry};

/// Also the name of the folder in Documents that version 0.1.0 used.
pub const OLD_NAME: &str = "Openfold";
const OLD_ID: &str = "com.sauravniraula.openfold";

/// Has to come before everything that reads settings. Windows are made later.
pub fn plugin() -> TauriPlugin<Wry> {
    tauri::plugin::Builder::new("renamed")
        .setup(|app, _| {
            let new = data_dir(app)?;
            let old = new.with_file_name(OLD_ID);
            if !waiting(&old, &new) {
                return Ok(());
            }
            let name = &app.package_info().name;
            // Starting anyway would show an empty library, and the files would never be taken over later.
            if !hidden_for_tests() && old_app_runs() {
                stop(&format!("Quit {OLD_NAME} first"), &format!("{OLD_NAME} is now called {name}. Your files and settings move over once {OLD_NAME} is closed. Quit it, then open {name} again."));
            }
            if let Err(e) = take_over(&old, &new, name) {
                stop(&format!("{name} could not take over your files"), &format!("They are still in {}. {}", old.display(), crate::files::explain(&e)));
            }
            // What the page remembers, such as the theme and the width of the sidebar. Not worth stopping for.
            #[cfg(target_os = "macos")]
            if let Ok(home) = app.path().home_dir() {
                let (from, to) = (home.join("Library/WebKit").join(OLD_ID), home.join("Library/WebKit").join(&app.config().identifier));
                if waiting(&from, &to) {
                    let _ = fs::rename(from, to);
                }
            }
            Ok(())
        })
        .build()
}

fn waiting(old: &Path, new: &Path) -> bool {
    old.is_dir() && fs::symlink_metadata(new).is_err()
}

/// The folder of the library goes first: when this stops halfway, the next start finishes it.
fn take_over(old: &Path, new: &Path, name: &str) -> io::Result<()> {
    if waiting(&old.join(OLD_NAME), &old.join(name)) {
        fs::rename(old.join(OLD_NAME), old.join(name))?;
    }
    fs::rename(old, new)?;
    let list = new.join("recent.json");
    if list.exists() {
        recent::follow(&list, &old.join(OLD_NAME), &new.join(name));
    }
    Ok(())
}

/// Removes the login item of the old app. True when there was one, so the new app can add its own.
pub fn drop_login_item(app: &AppHandle) -> bool {
    let item: Option<PathBuf> = if cfg!(target_os = "macos") {
        app.path().home_dir().ok().map(|d| d.join(format!("Library/LaunchAgents/{OLD_NAME}.plist")))
    } else if cfg!(target_os = "linux") {
        app.path().config_dir().ok().map(|d| d.join(format!("autostart/{OLD_NAME}.desktop")))
    } else {
        None
    };
    item.is_some_and(|i| fs::remove_file(i).is_ok())
}

#[cfg(target_os = "macos")]
fn old_app_runs() -> bool {
    use objc2_app_kit::NSRunningApplication;
    use objc2_foundation::NSString;
    NSRunningApplication::runningApplicationsWithBundleIdentifier(&NSString::from_str(OLD_ID)).count() > 0
}

#[cfg(target_os = "linux")]
fn old_app_runs() -> bool {
    let all = fs::read_dir("/proc").into_iter().flatten().flatten();
    all.filter_map(|p| fs::read_to_string(p.path().join("comm")).ok()).any(|name| name.trim() == "openfold")
}

#[cfg(not(any(target_os = "macos", target_os = "linux")))]
fn old_app_runs() -> bool {
    false
}

/// Says why the app cannot start, and ends it. Nothing has been changed by then.
fn stop(title: &str, text: &str) -> ! {
    eprintln!("{title}. {text}");
    #[cfg(target_os = "macos")]
    if let Some(main) = objc2::MainThreadMarker::new().filter(|_| !hidden_for_tests()) {
        use objc2_app_kit::NSAlert;
        use objc2_foundation::NSString;
        let alert = NSAlert::new(main);
        alert.setMessageText(&NSString::from_str(title));
        alert.setInformativeText(&NSString::from_str(text));
        alert.runModal();
    }
    std::process::exit(1)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn put(path: PathBuf, text: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }

    #[test]
    fn takes_everything_over_once() {
        let tmp = tempfile::tempdir().unwrap();
        let (old, new) = (tmp.path().join(OLD_ID), tmp.path().join("new"));
        assert!(!waiting(&old, &new), "nothing to take over");
        put(old.join("Openfold/Plans/a.board"), "a");
        put(old.join("mcp.json"), "m");
        put(old.join("fonts/fonts.json"), "f");
        put(old.join("recent.json"), &serde_json::json!([{ "path": old.join("Openfold/Plans/a.board"), "opened": 2 }, { "path": "/else/b.md", "opened": 1 }]).to_string());
        assert!(waiting(&old, &new));
        take_over(&old, &new, "Openpleat").unwrap();
        let read = |name: &str| fs::read_to_string(new.join(name)).unwrap();
        assert_eq!((read("Openpleat/Plans/a.board"), read("mcp.json"), read("fonts/fonts.json")), ("a".into(), "m".into(), "f".into()));
        assert!(!old.exists() && !new.join("Openfold").exists());
        let list: serde_json::Value = serde_json::from_str(&read("recent.json")).unwrap();
        assert_eq!((list[0]["path"].as_str(), list[1]["path"].as_str()), (new.join("Openpleat/Plans/a.board").to_str(), Some("/else/b.md")));
        // An old copy that is opened again later does not replace anything.
        put(old.join("Openfold/b.md"), "b");
        assert!(!waiting(&old, &new));
    }

    #[test]
    fn finishes_what_stopped_halfway() {
        let tmp = tempfile::tempdir().unwrap();
        let (old, new) = (tmp.path().join(OLD_ID), tmp.path().join("new"));
        put(old.join("Openpleat/a.md"), "a");
        take_over(&old, &new, "Openpleat").unwrap();
        assert_eq!(fs::read_to_string(new.join("Openpleat/a.md")).unwrap(), "a");
    }
}
