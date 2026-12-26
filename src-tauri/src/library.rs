//! Where the library is: a folder in the app's own data unless the person chose another one.
//!
//! Changing the place can take the files along. That never replaces anything, and is undone when it fails halfway.

use crate::workspace::{self, rename_new, Workspace};
use crate::{ask, data_dir, files, recent, renamed, sync, AppState, DialogGuard, Reply};
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

/// Written by the system into folders a person looked at.
const LITTER: [&str; 2] = [".DS_Store", ".localized"];
static SETTLING: Mutex<()> = Mutex::new(());

#[derive(Serialize, Deserialize, Default, Clone, Debug, PartialEq)]
struct Settings {
    /// The folder the person chose. None is the app's own.
    path: Option<PathBuf>,
}

fn write(data: &Path, settings: &Settings) -> Reply<()> {
    fs::create_dir_all(data).map_err(|e| files::explain(&e))?;
    files::write_atomic(&data.join("library.json"), &serde_json::to_vec(settings).map_err(|e| e.to_string())?)
}

/// Reads the setting. Version 0.1.0 had none and kept everything in Documents, so on the first start after it the files
/// move over. Where that is not possible, the old folder stays in use.
fn settle(data: &Path, own: &Path, old: Option<PathBuf>) -> Settings {
    let _one = SETTLING.lock().unwrap();
    if let Ok(bytes) = fs::read(data.join("library.json")) {
        return serde_json::from_slice(&bytes).unwrap_or_default();
    }
    let mut settings = Settings::default();
    let list = data.join("recent.json");
    // Only someone who used the app before has files there. Others are not asked for access to their documents.
    if let Some(old) = old.filter(|old| list.exists() && old.is_dir()) {
        match move_all(&old, own) {
            Ok(()) => {
                leave(&old);
                recent::follow(&list, &old, own);
            }
            Err(e) => {
                eprintln!("The library stays in {}: {e}", old.display());
                settings.path = Some(old);
            }
        }
    }
    if let Err(e) = write(data, &settings) {
        eprintln!("The place of the library could not be stored: {e}");
    }
    settings
}

fn own(app: &AppHandle) -> Reply<PathBuf> {
    Ok(data_dir(app)?.join(&app.package_info().name))
}

/// The folder of the library, and whether it is the app's own.
pub fn place(app: &AppHandle) -> Reply<(PathBuf, bool)> {
    let (data, own) = (data_dir(app)?, own(app)?);
    let documents = app.path().document_dir().ok();
    #[cfg(debug_assertions)]
    let documents = if std::env::var_os("OPENPLEAT_DATA_DIR").is_some() { Some(data.join("Documents")) } else { documents };
    let settings = settle(&data, &own, documents.map(|d| d.join(renamed::OLD_NAME)));
    match settings.path {
        None => {
            fs::create_dir_all(&own).map_err(|e| files::explain(&e))?;
            Ok((own, true))
        }
        // Never made again: on a disk that is not connected, that would start an empty library in its place.
        Some(path) if path.is_dir() => Ok((path, false)),
        Some(path) => Err(format!("{} can’t be found. If it is on a disk that isn’t connected, connect it and try again, or choose another folder.", path.display())),
    }
}

fn contents(dir: &Path) -> io::Result<Vec<std::ffi::OsString>> {
    let names = fs::read_dir(dir)?.map(|e| e.map(|e| e.file_name())).collect::<io::Result<Vec<_>>>()?;
    Ok(names.into_iter().filter(|n| !LITTER.iter().any(|l| n == l)).collect())
}

/// Removes a folder of the app that nothing is left in.
fn leave(dir: &Path) {
    if contents(dir).is_ok_and(|c| c.is_empty()) {
        LITTER.iter().for_each(|l| drop(fs::remove_file(dir.join(l))));
        let _ = fs::remove_dir(dir);
    }
}

fn copy(from: &Path, to: &Path) -> io::Result<()> {
    let kind = fs::symlink_metadata(from)?.file_type();
    if kind.is_dir() {
        fs::create_dir(to)?;
        for entry in fs::read_dir(from)? {
            let name = entry?.file_name();
            copy(&from.join(&name), &to.join(&name))?;
        }
        return Ok(());
    }
    #[cfg(unix)]
    if kind.is_symlink() {
        return std::os::unix::fs::symlink(fs::read_link(from)?, to);
    }
    fs::copy(from, to).map(drop)
}

fn remove(path: &Path) -> io::Result<()> {
    if fs::symlink_metadata(path)?.is_dir() { fs::remove_dir_all(path) } else { fs::remove_file(path) }
}

/// Moves everything in one folder into another. Either all of it moves or nothing does.
fn move_all(from: &Path, to: &Path) -> Reply<()> {
    let failed = |e: io::Error| format!("Your files could not be moved, so they stay where they are. {}", files::explain(&e));
    fs::create_dir_all(to).map_err(failed)?;
    let (from, to) = (fs::canonicalize(from).map_err(failed)?, fs::canonicalize(to).map_err(failed)?);
    if to.starts_with(&from) {
        return Err("The new folder is inside the current one. Choose a folder outside it.".into());
    }
    let names = contents(&from).map_err(failed)?;
    if let Some(name) = names.iter().find(|n| fs::symlink_metadata(to.join(n)).is_ok()) {
        return Err(format!("The new folder already has something named “{}”, so nothing was moved.", name.to_string_lossy()));
    }
    let mut copied = Vec::new();
    for (i, name) in names.iter().enumerate() {
        let (a, b) = (from.join(name), to.join(name));
        let done = match rename_new(&a, &b) {
            Err(e) if e.kind() == ErrorKind::CrossesDevices => {
                copied.push(name);
                copy(&a, &b)
            }
            r => r,
        };
        if let Err(e) = done {
            for name in &names[..=i] {
                let (a, b) = (from.join(name), to.join(name));
                // A copy is dropped only while the original is still there.
                let _ = if copied.contains(&name) { if fs::symlink_metadata(&a).is_ok() { remove(&b) } else { Ok(()) } } else if name == &names[i] { Ok(()) } else { rename_new(&b, &a) };
            }
            return Err(failed(e));
        }
    }
    // Everything has arrived. An original that can't be removed is only a spare copy.
    copied.iter().for_each(|n| drop(remove(&from.join(n))));
    Ok(())
}

/// Whether documents can be kept there.
fn check(app: &AppHandle, path: &Path) -> Reply<()> {
    if path.parent().is_none() || app.path().home_dir().is_ok_and(|h| h == path) {
        return Err("Choose a folder just for your documents, not a whole disk or home folder.".into());
    }
    let probe = path.join(format!(".openpleat-{}", std::process::id()));
    fs::write(&probe, "").and_then(|()| fs::remove_file(&probe)).map_err(|e| format!("Openpleat can’t keep files in “{}”. {}", files::file_name(path), files::explain(&e)))
}

#[derive(Serialize)]
pub struct Changed {
    /// Where the library was, when its files moved along.
    moved: Option<PathBuf>,
    library: Workspace,
}

/// `to` is None for the app's own folder.
fn change(app: &AppHandle, to: Option<PathBuf>, take: bool) -> Reply<Changed> {
    let (data, own) = (data_dir(app)?, own(app)?);
    let before = settle(&data, &own, None);
    let from = files::resolve(before.path.as_deref().unwrap_or(&own));
    let target = files::resolve(to.as_deref().unwrap_or(&own));
    let after = Settings { path: to.filter(|_| target != files::resolve(&own)) };
    if after.path.is_none() {
        fs::create_dir_all(&own).map_err(|e| files::explain(&e))?;
    } else {
        check(app, &target)?;
    }
    let mut moved = None;
    write(&data, &Settings { path: after.path.as_ref().map(|_| target.clone()) })?;
    if take && from != target && from.is_dir() {
        if let Err(e) = move_all(&from, &target) {
            write(&data, &before)?;
            return Err(e);
        }
        recent::follow(&data.join("recent.json"), &from, &target);
        app.state::<AppState>().follow(&from, Some(&target));
        moved = Some(from);
    }
    Ok(Changed { moved, library: workspace::open(app, &target, after.path.is_none())? })
}

/// Asks for a folder, unless it goes back to the app's own, and whether to take the files along. None when cancelled.
#[tauri::command]
pub async fn library_change(app: AppHandle, window: WebviewWindow, default: bool) -> Reply<Option<Changed>> {
    let to = if default { None } else {
        let picked = {
            let _open = DialogGuard::new(&app);
            app.dialog().file().set_parent(&window).set_title("Choose where Openpleat keeps your documents").set_can_create_directories(true).blocking_pick_folder().and_then(|p| p.into_path().ok())
        };
        #[cfg(debug_assertions)]
        let picked = crate::debug::chosen(picked.into_iter().collect()).pop();
        let Some(picked) = picked else { return Ok(None) };
        Some(picked)
    };
    let target = files::resolve(to.as_deref().unwrap_or(&own(&app)?));
    let mut take = false;
    if let Ok((from, _)) = place(&app) {
        let from = files::resolve(&from);
        if from != target && contents(&from).is_ok_and(|c| !c.is_empty()) {
            let title = if default { "Move your files back to the default folder?".into() } else { format!("Move your files to “{}”?", files::file_name(&target)) };
            let text = format!("Openpleat will show what is in the new folder. If you leave your files, they stay in {}.", from.display());
            match ask(&app, title, &text, "Move Files", Some("Leave Files")) {
                "Move Files" => take = true,
                "Leave Files" => {}
                _ => return Ok(None),
            }
        }
    }
    let _still = sync::hold(&app).await;
    change(&app, to, take).map(Some)
}

/// The same for an MCP client, which names the folder itself while its call is running.
#[tauri::command]
pub async fn mcp_set_library(app: AppHandle, mcp: State<'_, crate::mcp::Mcp>, path: Option<String>, take: bool) -> Reply<Changed> {
    let to = path.map(|p| crate::mcp::agent_path(&mcp, &p)).transpose()?;
    if let Some(to) = &to {
        fs::create_dir_all(to).map_err(|e| files::explain(&e))?;
    } else if !mcp.busy() {
        return Err("Not allowed".into());
    }
    let _still = sync::hold(&app).await;
    change(&app, to, take)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn put(dir: &Path, name: &str, text: &str) {
        let path = dir.join(name);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, text).unwrap();
    }
    fn read(dir: &Path, name: &str) -> Option<String> {
        fs::read_to_string(dir.join(name)).ok()
    }

    #[test]
    fn moves_everything_or_nothing() {
        let tmp = tempfile::tempdir().unwrap();
        let (a, b) = (tmp.path().join("a"), tmp.path().join("b"));
        for (name, text) in [("one.md", "1"), ("deep/two.md", "2"), (".hidden", "h"), (".DS_Store", "x")] {
            put(&a, name, text);
        }
        put(&b, "one.md", "other");
        assert!(move_all(&a, &b).unwrap_err().contains("“one.md”"));
        assert_eq!((read(&a, "one.md"), read(&b, "one.md"), read(&a, "deep/two.md")), (Some("1".into()), Some("other".into()), Some("2".into())));
        assert!(move_all(&a, &a.join("deep")).unwrap_err().contains("inside the current one"));

        fs::remove_file(b.join("one.md")).unwrap();
        move_all(&a, &b).unwrap();
        assert_eq!((read(&b, "one.md"), read(&b, "deep/two.md"), read(&b, ".hidden")), (Some("1".into()), Some("2".into()), Some("h".into())));
        leave(&a);
        assert!(!a.exists());
        // Into the folder around it.
        move_all(&b.join("deep"), &b).unwrap();
        assert_eq!(read(&b, "two.md"), Some("2".into()));
    }

    #[test]
    fn copies_keep_folders_and_links() {
        let tmp = tempfile::tempdir().unwrap();
        let (a, b) = (tmp.path().join("a"), tmp.path().join("b"));
        put(&a, "deep/two.md", "2");
        #[cfg(unix)]
        std::os::unix::fs::symlink("deep/two.md", a.join("link.md")).unwrap();
        copy(&a, &b).unwrap();
        assert_eq!(read(&b, "deep/two.md"), Some("2".into()));
        #[cfg(unix)]
        assert_eq!(fs::read_link(b.join("link.md")).unwrap(), Path::new("deep/two.md"));
        remove(&b).unwrap();
        assert!(!b.exists() && a.exists());
    }

    #[test]
    fn files_of_the_first_version_move_over_once() {
        let tmp = tempfile::tempdir().unwrap();
        let (data, old) = (tmp.path().join("data"), tmp.path().join("Documents/Openfold"));
        let own = data.join("Openpleat");
        put(&old, "plan.board", "b");
        // Someone new to the app: nothing in Documents is touched.
        let fresh = tmp.path().join("fresh");
        assert_eq!(settle(&fresh, &fresh.join("Openpleat"), Some(old.clone())), Settings::default());
        assert!(old.join("plan.board").exists() && fresh.join("library.json").exists());

        put(&data, "recent.json", &serde_json::json!([{ "path": old.join("plan.board"), "opened": 5 }, { "path": "/elsewhere/x.md", "opened": 4 }]).to_string());
        assert_eq!(settle(&data, &own, Some(old.clone())), Settings::default());
        assert_eq!(read(&own, "plan.board"), Some("b".into()));
        assert!(!old.exists());
        let list: serde_json::Value = serde_json::from_str(&read(&data, "recent.json").unwrap()).unwrap();
        assert_eq!((list[0]["path"].as_str(), list[1]["path"].as_str()), (own.join("plan.board").to_str(), Some("/elsewhere/x.md")));
        // Later folders of that name are the person's own business.
        put(&old, "new.md", "n");
        settle(&data, &own, Some(old.clone()));
        assert!(old.join("new.md").exists());
    }

    #[test]
    fn the_old_folder_stays_in_use_when_its_files_cannot_move() {
        let tmp = tempfile::tempdir().unwrap();
        let (data, old) = (tmp.path().join("data"), tmp.path().join("Documents/Openfold"));
        put(&old, "a.md", "old");
        put(&data, "recent.json", "[]");
        put(&data, "Openpleat/a.md", "new");
        let settled = Settings { path: Some(old.clone()) };
        assert_eq!(settle(&data, &data.join("Openpleat"), Some(old.clone())), settled);
        assert_eq!(settle(&data, &data.join("Openpleat"), None), settled);
        assert_eq!(read(&old, "a.md"), Some("old".into()));
    }
}
