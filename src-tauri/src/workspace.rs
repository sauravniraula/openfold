//! The library: the one folder all documents are kept in, shown in the sidebar. Its place is fixed.
//! Every operation is confined to it after resolving symlinks.

use crate::files::{self, file_name, OpenedFile};
use crate::{AppState, Reply};
use notify_debouncer_mini::notify::{Error as WatchError, RecommendedWatcher, RecursiveMode};
use notify_debouncer_mini::{new_debouncer, DebouncedEventBatch, Debouncer};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{self, ErrorKind, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::ipc::Response;
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_opener::OpenerExt;

const OUTSIDE: &str = "That is outside your library.";

/// Linux needs one watch per folder, so only listed folders are watched there. A recursive watch
/// is a single system resource on macOS and Windows.
const WATCH_EACH: bool = cfg!(not(any(target_os = "macos", windows)));

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Workspace {
    path: String,
    name: String,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Entry {
    path: String,
    name: String,
    kind: &'static str,
}

/// Listed folders, as the page names them, with their resolved location.
type Listed = Arc<Mutex<HashMap<PathBuf, PathBuf>>>;

struct Folder {
    /// Everything the page sees starts with this path.
    shown: PathBuf,
    /// The same folder with symlinks resolved.
    real: PathBuf,
    listed: Listed,
    watcher: Mutex<Option<Debouncer<RecommendedWatcher>>>,
    watch_each: bool,
}

#[derive(Default)]
pub struct Workspaces(Mutex<Option<Arc<Folder>>>);

fn text(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

fn explain(e: io::Error, name: &str) -> String {
    match e.kind() {
        ErrorKind::AlreadyExists => format!("“{name}” already exists here."),
        ErrorKind::NotFound => format!("“{name}” no longer exists."),
        ErrorKind::PermissionDenied => format!("You don’t have permission to use “{name}”."),
        _ => e.to_string(),
    }
}

/// Files that are never documents and would only bury the ones that are.
fn is_noise(name: &str) -> bool {
    name.starts_with('.') || ["node_modules", "bower_components", "__pycache__", "$recycle.bin", "system volume information", "thumbs.db", "desktop.ini"].contains(&name.to_lowercase().as_str())
}

/// Accepts names that work on every platform, so a folder can be shared between them.
fn check_name(name: &str) -> Reply<()> {
    let stem = name.split('.').next().unwrap_or_default().trim_end().to_uppercase();
    let numbered = |p: &str| stem.strip_prefix(p).is_some_and(|n| n.chars().count() == 1 && "123456789¹²³".contains(n));
    let bad = |c: char| c.is_control() || "/\\:".contains(c) || (cfg!(windows) && "<>\"|?*".contains(c));
    if name.trim().is_empty() {
        Err("Enter a name.".into())
    } else if name.contains(bad) {
        Err("A name can’t contain slashes, colons or control characters.".into())
    } else if name.starts_with([' ', '.']) || name.ends_with([' ', '.']) {
        Err("A name can’t start or end with a dot or a space.".into())
    } else if ["CON", "PRN", "AUX", "NUL"].contains(&stem.as_str()) || numbered("COM") || numbered("LPT") || is_noise(name) {
        Err(format!("“{name}” is a reserved name."))
    } else {
        Ok(())
    }
}

/// Renames without ever replacing what is already at `to`.
#[cfg(not(windows))]
fn rename_new(from: &Path, to: &Path) -> io::Result<()> {
    use rustix::{fs::{renameat_with, RenameFlags, CWD}, io::Errno};
    match renameat_with(CWD, from, CWD, to, RenameFlags::NOREPLACE) {
        // Some network and FAT volumes can't do it in one step, so look first.
        Err(Errno::INVAL | Errno::NOTSUP | Errno::NOSYS) => {
            if fs::symlink_metadata(to).is_ok() { Err(ErrorKind::AlreadyExists.into()) } else { fs::rename(from, to) }
        }
        r => r.map_err(Into::into),
    }
}

#[cfg(windows)]
fn rename_new(from: &Path, to: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    let wide = |p: &Path| p.as_os_str().encode_wide().chain([0]).collect::<Vec<u16>>();
    // `fs::rename` replaces an existing file, and this does not. SAFETY: both strings end in NUL.
    let ok = unsafe { windows_sys::Win32::Storage::FileSystem::MoveFileExW(wide(from).as_ptr(), wide(to).as_ptr(), 0) };
    if ok == 0 { Err(io::Error::last_os_error()) } else { Ok(()) }
}

/// True when `to` is `from` in other letter case on a volume that ignores case.
fn same_but_case(from: &Path, to: &Path) -> bool {
    let (a, b) = (file_name(from), file_name(to));
    let listed = || fs::read_dir(to.parent()?).ok().map(|mut d| d.any(|e| e.is_ok_and(|e| Some(e.file_name().as_os_str()) == to.file_name())));
    from.parent() == to.parent() && a != b && a.to_lowercase() == b.to_lowercase() && listed() == Some(false)
}

fn relocate(from: &Path, to: &Path) -> Reply<()> {
    match rename_new(from, to) {
        Err(e) if e.kind() == ErrorKind::AlreadyExists && same_but_case(from, to) => fs::rename(from, to),
        r => r,
    }
    .map_err(|e| {
        let name = if e.kind() == ErrorKind::AlreadyExists { to } else { from };
        explain(e, &file_name(name))
    })
}

impl Folder {
    fn open(path: &Path, watch_each: bool, changed: impl Fn(Vec<String>) + Send + 'static) -> Reply<Self> {
        let shown: PathBuf = std::path::absolute(path).map_err(|e| e.to_string())?.components().collect();
        let real = fs::canonicalize(&shown).map_err(|e| explain(e, &file_name(&shown)))?;
        if !real.is_dir() {
            return Err(format!("“{}” is not a folder.", file_name(&shown)));
        }
        let listed = Listed::default();
        let known = listed.clone();
        let watcher = new_debouncer(Duration::from_millis(250), move |batch: Result<DebouncedEventBatch, WatchError>| {
            let known = known.lock().unwrap();
            let dirs: Vec<String> = match batch {
                Ok(DebouncedEventBatch::Events(events)) => {
                    // A path stands for itself, in case it is a listed folder, and for its parent.
                    let paths: HashSet<&Path> = events.iter().filter(|e| !is_noise(&file_name(&e.path))).flat_map(|e| [Some(e.path.as_path()), e.path.parent()]).flatten().collect();
                    known.iter().filter(|(_, real)| paths.contains(real.as_path())).map(|(shown, _)| text(shown)).collect()
                }
                // Changes were missed, so everything may be stale.
                _ => known.keys().map(|p| text(p)).collect(),
            };
            drop(known);
            if !dirs.is_empty() {
                changed(dirs);
            }
        });
        let watcher = watcher.and_then(|mut w| {
            if !watch_each {
                w.watcher().watch(&real, RecursiveMode::Recursive)?;
            }
            Ok(w)
        });
        // The folder still works without live updates: the page also refreshes when it gets focus.
        let watcher = watcher.map_err(|e| eprintln!("Could not watch {}: {e}", real.display())).ok();
        Ok(Self { shown, real, listed, watcher: Mutex::new(watcher), watch_each })
    }

    fn info(&self) -> Workspace {
        let name = file_name(&self.shown);
        Workspace { path: text(&self.shown), name: if name.is_empty() { text(&self.shown) } else { name } }
    }

    /// Turns a path from the page into (shown, real). The last part may itself be a link and is not followed.
    fn locate(&self, path: &Path) -> Reply<(PathBuf, PathBuf)> {
        let inner = path.strip_prefix(&self.shown).or_else(|_| path.strip_prefix(&self.real)).map_err(|_| OUTSIDE)?;
        if inner.components().any(|c| !matches!(c, Component::Normal(_))) {
            return Err(OUTSIDE.into());
        }
        let (Some(name), Some(parent)) = (inner.file_name(), inner.parent()) else {
            return Ok((self.shown.clone(), self.real.clone()));
        };
        let parent = fs::canonicalize(self.real.join(parent)).map_err(|e| explain(e, &file_name(parent)))?;
        if !parent.starts_with(&self.real) {
            return Err(OUTSIDE.into());
        }
        Ok((self.shown.join(inner), parent.join(name)))
    }

    /// Like `locate`, but follows a link in the last part too.
    fn resolve(&self, path: &Path) -> Reply<(PathBuf, PathBuf)> {
        let (shown, real) = self.locate(path)?;
        let real = fs::canonicalize(real).map_err(|e| explain(e, &file_name(&shown)))?;
        if real.starts_with(&self.real) { Ok((shown, real)) } else { Err(OUTSIDE.into()) }
    }

    fn dir(&self, path: &Path) -> Reply<(PathBuf, PathBuf)> {
        let found = self.resolve(path)?;
        if found.1.is_dir() { Ok(found) } else { Err(format!("“{}” is not a folder.", file_name(&found.0))) }
    }

    /// An existing file, folder or link that may be renamed, moved or trashed.
    fn item(&self, path: &Path) -> Reply<(PathBuf, PathBuf)> {
        let (shown, real) = self.locate(path)?;
        if shown == self.shown {
            return Err("The library itself can’t be changed.".into());
        }
        fs::symlink_metadata(&real).map_err(|e| explain(e, &file_name(&shown)))?;
        Ok((shown, real))
    }

    fn entry(&self, shown: &Path, real: &Path, kind: fs::FileType) -> Entry {
        // Links that lead out of the folder can't be opened, so they are listed as unsupported.
        let kind = if kind.is_symlink() {
            fs::canonicalize(real).ok().filter(|t| t.starts_with(&self.real)).and_then(|t| fs::metadata(t).ok()).map(|m| m.file_type())
        } else {
            Some(kind)
        };
        let kind = match kind {
            Some(k) if k.is_dir() => "folder",
            Some(k) if k.is_file() => files::kind_of(shown).unwrap_or("other"),
            _ => "other",
        };
        Entry { path: text(shown), name: file_name(shown), kind }
    }

    fn entry_at(&self, shown: &Path, real: &Path) -> Reply<Entry> {
        let meta = fs::symlink_metadata(real).map_err(|e| explain(e, &file_name(shown)))?;
        Ok(self.entry(shown, real, meta.file_type()))
    }

    fn list(&self, path: &Path) -> Reply<Vec<Entry>> {
        let (shown, real) = self.dir(path)?;
        // Watch before reading, so a change in between is reported rather than missed.
        let new = self.listed.lock().unwrap().insert(shown.clone(), real.clone()).is_none();
        if self.watch_each {
            if let Some(w) = self.watcher.lock().unwrap().as_mut() {
                if let (Err(e), true) = (w.watcher().watch(&real, RecursiveMode::NonRecursive), new) {
                    eprintln!("Could not watch {}: {e}", real.display());
                }
            }
        }
        let read = fs::read_dir(&real).map_err(|e| explain(e, &file_name(&shown)))?;
        Ok(read
            .filter_map(|e| {
                let e = e.ok()?;
                // A name that isn't Unicode can't make the round trip through the page.
                let name = e.file_name().into_string().ok()?;
                (!is_noise(&name)).then(|| Some(self.entry(&shown.join(&name), &e.path(), e.file_type().ok()?)))?
            })
            .collect())
    }

    fn create(&self, parent: &Path, name: &str, folder: bool) -> Reply<Entry> {
        check_name(name)?;
        let (shown, real) = self.dir(parent)?;
        let (shown, real) = (shown.join(name), real.join(name));
        if folder {
            fs::create_dir(&real)
        } else if files::kind_of(&real).is_some() {
            fs::OpenOptions::new().write(true).create_new(true).open(&real).map(|_| ())
        } else {
            return Err("End the name in .board, .md or .html.".into());
        }
        .map_err(|e| if e.kind() == ErrorKind::NotFound { "That folder no longer exists.".into() } else { explain(e, name) })?;
        self.entry_at(&shown, &real)
    }

    /// Makes a document without ever replacing one: a name that is taken gets a number.
    fn add(&self, parent: &Path, name: &str, kind: &str, data: &[u8]) -> Reply<Entry> {
        let (shown, real) = self.dir(parent)?;
        let stem = Path::new(name).file_stem().filter(|_| files::kind_of(Path::new(name)) == Some(kind)).and_then(|s| s.to_str()).unwrap_or(name);
        let stem = if check_name(stem).is_ok() { stem } else { "Untitled" };
        let ext = files::extensions(kind)[0];
        let mut n = 1;
        loop {
            let name = if n == 1 { format!("{stem}.{ext}") } else { format!("{stem} {n}.{ext}") };
            let target = real.join(&name);
            match fs::OpenOptions::new().write(true).create_new(true).open(&target) {
                Err(e) if e.kind() == ErrorKind::AlreadyExists => n += 1,
                Err(e) => return Err(explain(e, &name)),
                Ok(mut file) => {
                    if let Err(e) = file.write_all(data).and_then(|_| file.sync_all()) {
                        let _ = fs::remove_file(&target);
                        return Err(files::explain(&e));
                    }
                    return self.entry_at(&shown.join(&name), &target);
                }
            }
        }
    }

    /// Returns the previous path along with the renamed entry.
    fn rename(&self, path: &Path, name: &str) -> Reply<(PathBuf, Entry)> {
        check_name(name)?;
        let (shown, real) = self.item(path)?;
        // An open tab keeps its editor, so a document can't become another kind of document.
        let is_dir = fs::metadata(&real).is_ok_and(|m| m.is_dir());
        if let Some(kind) = files::kind_of(&real).filter(|k| !is_dir && files::kind_of(Path::new(name)) != Some(k)) {
            return Err(format!("Keep the .{} ending.", files::extensions(kind).join(" or .")));
        }
        let (to, target) = (shown.with_file_name(name), real.with_file_name(name));
        if to != shown {
            relocate(&real, &target)?;
            self.forget(&shown);
        }
        Ok((shown, self.entry_at(&to, &target)?))
    }

    fn move_to(&self, path: &Path, parent: &Path) -> Reply<(PathBuf, Entry)> {
        let (shown, real) = self.item(path)?;
        let (to, target) = self.dir(parent)?;
        if target.starts_with(&real) {
            return Err("A folder can’t be moved into itself.".into());
        }
        let name = real.file_name().ok_or(OUTSIDE)?;
        // Already there, possibly reached through a link.
        if real.parent() == Some(&target) {
            return Ok((shown.clone(), self.entry_at(&shown, &real)?));
        }
        let (to, target) = (to.join(name), target.join(name));
        relocate(&real, &target)?;
        self.forget(&shown);
        Ok((shown, self.entry_at(&to, &target)?))
    }

    fn forget(&self, shown: &Path) {
        self.listed.lock().unwrap().retain(|p, _| !p.starts_with(shown));
    }

    fn trash(&self, path: &Path) -> Reply<PathBuf> {
        let (shown, real) = self.item(path)?;
        #[allow(unused_mut)]
        let mut trash = trash::TrashContext::default();
        #[cfg(target_os = "macos")]
        {
            // The default asks Finder through AppleScript, which needs the automation permission.
            use trash::macos::{DeleteMethod, TrashContextExtMacos};
            trash.set_delete_method(DeleteMethod::NsFileManager);
        }
        trash.delete(&real).map_err(|e| format!("Could not move “{}” to the trash. {e}", file_name(&shown)))?;
        self.forget(&shown);
        Ok(shown)
    }
}

impl AppState {
    /// Lets open documents keep saving after their file moved, and only to the new place.
    fn follow(&self, from: &Path, to: Option<&Path>) {
        let mut approved = self.approved.lock().unwrap();
        let moved: Vec<PathBuf> = approved.iter().filter(|p| p.starts_with(from)).cloned().collect();
        for old in moved {
            approved.remove(&old);
            if let (Some(to), Ok(inner)) = (to, old.strip_prefix(from)) {
                // Joining an empty path would add a trailing slash.
                approved.insert(if inner.as_os_str().is_empty() { to.to_path_buf() } else { to.join(inner) });
            }
        }
    }
}

fn current(app: &AppHandle) -> Reply<Arc<Folder>> {
    app.state::<Workspaces>().0.lock().unwrap().clone().ok_or_else(|| "Your library is not available.".into())
}

/// Where the library is: a folder named after the app in the user's documents. There is no setting for it.
fn place(app: &AppHandle) -> Reply<PathBuf> {
    let name = &app.package_info().name;
    #[cfg(debug_assertions)]
    if std::env::var_os("OPENFOLD_DATA_DIR").is_some() {
        return Ok(crate::data_dir(app)?.join(name));
    }
    // Linux only knows the documents folder once a desktop has set it up. Without that, it is where it usually is.
    let documents = app.path().document_dir().or_else(|_| app.path().home_dir().map(|home| home.join("Documents")));
    documents.map(|d| d.join(name)).map_err(|e| e.to_string())
}

fn open(app: &AppHandle, path: &Path) -> Reply<Workspace> {
    let handle = app.clone();
    let folder = Folder::open(path, WATCH_EACH, move |dirs| { let _ = handle.emit_to("main", "workspace-change", dirs); })?;
    let info = folder.info();
    *app.state::<Workspaces>().0.lock().unwrap() = Some(Arc::new(folder));
    Ok(info)
}

/// Saves a document that has no file yet. None when the library can't take it, so the user can be asked for a place.
pub fn keep(app: &AppHandle, name: &str, kind: &str, data: &[u8]) -> Option<PathBuf> {
    let folder = current(app).ok()?;
    let entry = folder.add(&folder.shown, name, kind, data).map_err(|e| eprintln!("Could not save “{name}” in the library: {e}")).ok()?;
    Some(entry.path.into())
}

/// Opens the library, and makes its folder when it is missing.
#[tauri::command]
pub async fn library(app: AppHandle) -> Reply<Workspace> {
    let path = place(&app)?;
    fs::create_dir_all(&path).map_err(|e| explain(e, &file_name(&path)))?;
    // The same spelling as file dialogs and saving use, so a document is never open twice.
    open(&app, &files::resolve(&path))
}

#[tauri::command]
pub async fn list_dir(app: AppHandle, path: PathBuf) -> Reply<Vec<Entry>> {
    current(&app)?.list(&path)
}

#[tauri::command]
pub async fn create_entry(app: AppHandle, parent: PathBuf, name: String, folder: bool) -> Reply<Entry> {
    current(&app)?.create(&parent, &name, folder)
}

#[tauri::command]
pub async fn create_document(app: AppHandle, parent: PathBuf, name: String, kind: String, content: String) -> Reply<Entry> {
    current(&app)?.add(&parent, &name, &kind, content.as_bytes())
}

#[tauri::command]
pub async fn rename_entry(app: AppHandle, state: State<'_, AppState>, path: PathBuf, name: String) -> Reply<Entry> {
    let (old, entry) = current(&app)?.rename(&path, &name)?;
    state.follow(&old, Some(Path::new(&entry.path)));
    Ok(entry)
}

#[tauri::command]
pub async fn move_entry(app: AppHandle, state: State<'_, AppState>, path: PathBuf, new_parent: PathBuf) -> Reply<Entry> {
    let (old, entry) = current(&app)?.move_to(&path, &new_parent)?;
    state.follow(&old, Some(Path::new(&entry.path)));
    Ok(entry)
}

#[tauri::command]
pub async fn trash_entry(app: AppHandle, state: State<'_, AppState>, path: PathBuf) -> Reply<()> {
    let old = current(&app)?.trash(&path)?;
    state.follow(&old, None);
    Ok(())
}

#[tauri::command]
pub async fn confirm_trash(app: AppHandle, window: WebviewWindow, name: String, unsaved: bool) -> Reply<bool> {
    let detail = if unsaved { "It has unsaved changes. They stay open in a tab, so you can save them somewhere else." } else { "You can restore it from the trash." };
    Ok(app.dialog().message(detail).title(format!("Move “{name}” to the trash?")).kind(MessageDialogKind::Warning).parent(&window)
        .buttons(MessageDialogButtons::OkCancelCustom("Move to Trash".into(), "Cancel".into())).blocking_show())
}

#[tauri::command]
pub async fn open_entry(app: AppHandle, state: State<'_, AppState>, path: PathBuf) -> Reply<OpenedFile> {
    let (shown, _) = current(&app)?.resolve(&path)?;
    let doc = files::read_document(&shown)?;
    state.approve(&shown);
    Ok(doc)
}

/// The bytes of a file dragged from the sidebar, which counts as dropping it on the window.
#[tauri::command]
pub async fn read_entry(app: AppHandle, state: State<'_, AppState>, path: PathBuf) -> Reply<Response> {
    let (shown, real) = current(&app)?.resolve(&path)?;
    let bytes = fs::read(real).map_err(|e| explain(e, &file_name(&shown)))?;
    state.approve(&shown);
    Ok(Response::new(bytes))
}

#[tauri::command]
pub async fn reveal_entry(app: AppHandle, path: PathBuf) -> Reply<()> {
    let (_, real) = current(&app)?.locate(&path)?;
    app.opener().reveal_item_in_dir(real).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc::{channel, Receiver};

    fn setup(watch_each: bool) -> (tempfile::TempDir, Folder, Receiver<Vec<String>>) {
        let tmp = tempfile::tempdir().unwrap();
        let root = tmp.path().join("work");
        fs::create_dir_all(root.join("docs/deep")).unwrap();
        fs::write(root.join("docs/note.md"), "# Note").unwrap();
        fs::write(root.join("a.board"), "").unwrap();
        fs::write(tmp.path().join("secret.md"), "secret").unwrap();
        let (tx, rx) = channel();
        let folder = Folder::open(&root, watch_each, move |dirs| { let _ = tx.send(dirs); }).unwrap();
        (tmp, folder, rx)
    }
    fn names(f: &Folder, dir: &str) -> Vec<(String, &'static str)> {
        let mut all: Vec<_> = f.list(&f.shown.join(dir)).unwrap().into_iter().map(|e| (e.name, e.kind)).collect();
        all.sort();
        all
    }

    #[test]
    fn lists_one_folder_without_noise() {
        let (_tmp, f, _rx) = setup(false);
        for d in [".git", "node_modules"] {
            fs::create_dir(f.shown.join(d)).unwrap();
        }
        fs::write(f.shown.join(".hidden.md"), "").unwrap();
        fs::write(f.shown.join("photo.png"), "").unwrap();
        fs::write(f.shown.join("Page.HTM"), "").unwrap();
        let expect = [("Page.HTM", "html"), ("a.board", "canvas"), ("docs", "folder"), ("photo.png", "other")];
        assert_eq!(names(&f, ""), expect.map(|(n, k)| (n.to_string(), k)));
        let note = &f.list(&f.shown.join("docs")).unwrap().into_iter().find(|e| e.kind == "markdown").unwrap();
        assert_eq!(Path::new(&note.path), f.shown.join("docs/note.md"));
        assert!(f.list(&f.shown.join("a.board")).is_err());
    }

    #[test]
    fn rejects_paths_outside_the_folder() {
        let (tmp, f, _rx) = setup(false);
        for path in [tmp.path().to_path_buf(), tmp.path().join("secret.md"), f.shown.join("../secret.md"), f.shown.join("docs/../../secret.md"), tmp.path().join("work-other"), PathBuf::from("docs"), PathBuf::from("/")] {
            assert!(f.list(&path).is_err() && f.resolve(&path).is_err() && f.item(&path).is_err(), "{path:?}");
            assert!(f.create(&path, "x.md", false).is_err() && f.move_to(&f.shown.join("a.board"), &path).is_err(), "{path:?}");
            assert!(f.rename(&path, "x.md").is_err() && f.trash(&path).is_err(), "{path:?}");
        }
        // The folder itself is not an item in it.
        assert!(f.rename(&f.shown, "x").is_err() && f.trash(&f.shown).is_err() && f.move_to(&f.shown, &f.shown.join("docs")).is_err());
        assert_eq!(fs::read_to_string(tmp.path().join("secret.md")).unwrap(), "secret");
        // The resolved form of a path inside the folder is the same place.
        assert_eq!(f.locate(&f.real.join("docs")).unwrap().0, f.shown.join("docs"));
    }

    #[cfg(unix)]
    #[test]
    fn links_cannot_lead_out() {
        use std::os::unix::fs::symlink;
        let (tmp, f, _rx) = setup(false);
        fs::create_dir(tmp.path().join("out")).unwrap();
        fs::write(tmp.path().join("out/x.md"), "x").unwrap();
        symlink(tmp.path().join("out"), f.shown.join("escape")).unwrap();
        symlink(tmp.path().join("secret.md"), f.shown.join("leak.md")).unwrap();
        symlink("docs", f.shown.join("inside")).unwrap();
        symlink("gone.md", f.shown.join("broken.md")).unwrap();
        let all = names(&f, "");
        for (name, kind) in [("escape", "other"), ("leak.md", "other"), ("broken.md", "other"), ("inside", "folder")] {
            assert!(all.contains(&(name.into(), kind)), "{name}: {all:?}");
        }
        for path in ["escape", "escape/x.md", "leak.md", "broken.md"] {
            assert!(f.resolve(&f.shown.join(path)).is_err(), "{path}");
        }
        assert!(f.create(&f.shown.join("escape"), "y.md", false).is_err());
        assert!(f.move_to(&f.shown.join("a.board"), &f.shown.join("escape")).is_err());
        assert!(f.item(&f.shown.join("escape/x.md")).is_err());
        // Renaming a link changes the link, not what it points to.
        f.rename(&f.shown.join("leak.md"), "still.md").unwrap();
        assert!(tmp.path().join("secret.md").exists() && f.shown.join("still.md").is_symlink());
        // A folder can't be moved into itself through a link either.
        assert!(f.move_to(&f.shown.join("docs"), &f.shown.join("inside")).is_err());
        assert_eq!(names(&f, "inside"), names(&f, "docs"));
    }

    #[test]
    fn rejects_bad_names() {
        let (_tmp, f, _rx) = setup(false);
        for name in ["", " ", ".", "..", "../x.md", "a/b.md", "a\\b.md", "c:d.md", ".hidden.md", "x.md.", "x.md ", " x.md", "CON", "con.md", "nul.board", "Com1.md", "LPT9.html", "COM¹.md", "a\0.md", "a\n.md", "node_modules"] {
            assert!(f.create(&f.shown, name, true).is_err(), "folder {name:?}");
            assert!(f.create(&f.shown, name, false).is_err(), "file {name:?}");
            assert!(f.rename(&f.shown.join("a.board"), name).is_err(), "rename {name:?}");
        }
        assert!(f.create(&f.shown, "run.sh", false).is_err());
        for name in ["Console.md", "com10.md", "naïve café.md", "日本語.md", "v1.2 notes.md", "com.md"] {
            assert_eq!(f.create(&f.shown, name, false).unwrap().name, name);
        }
    }

    #[test]
    fn never_overwrites() {
        let (_tmp, f, _rx) = setup(false);
        let (one, two) = (f.shown.join("one.md"), f.shown.join("two.md"));
        fs::write(&one, "1").unwrap();
        fs::write(&two, "2").unwrap();
        fs::write(f.shown.join("note.md"), "top").unwrap();
        fs::create_dir(f.shown.join("deep")).unwrap();
        assert!(f.create(&f.shown, "one.md", false).unwrap_err().contains("already exists"));
        assert!(f.create(&f.shown, "docs", true).unwrap_err().contains("already exists"));
        assert!(f.rename(&one, "two.md").unwrap_err().contains("already exists"));
        assert!(f.move_to(&f.shown.join("note.md"), &f.shown.join("docs")).unwrap_err().contains("already exists"));
        // An empty folder is something plain rename would silently replace.
        assert!(f.move_to(&f.shown.join("deep"), &f.shown.join("docs")).unwrap_err().contains("already exists"));
        assert_eq!((fs::read_to_string(&one).unwrap(), fs::read_to_string(&two).unwrap()), ("1".into(), "2".into()));
        assert_eq!(fs::read_to_string(f.shown.join("docs/note.md")).unwrap(), "# Note");
    }

    #[test]
    fn new_documents_take_a_free_name() {
        let (_tmp, f, _rx) = setup(false);
        let add = |dir: &str, name: &str, kind: &str, data: &str| f.add(&f.shown.join(dir), name, kind, data.as_bytes()).map(|e| e.name);
        assert_eq!(add("", "Untitled note", "markdown", "one").unwrap(), "Untitled note.md");
        assert_eq!(add("", "Untitled note", "markdown", "two").unwrap(), "Untitled note 2.md");
        assert_eq!(fs::read_to_string(f.shown.join("Untitled note.md")).unwrap(), "one");
        // The ending is not doubled, but a dot in a name is no ending.
        assert_eq!(add("docs", "note.md", "markdown", "").unwrap(), "note 2.md");
        assert_eq!(add("docs", "v1.2", "canvas", "").unwrap(), "v1.2.board");
        assert_eq!(add("", "a/b", "html", "").unwrap(), "Untitled.html");
        assert!(add("..", "x", "markdown", "").is_err() && add("gone", "x", "markdown", "").is_err());
    }

    #[test]
    fn renames_case_only_and_keeps_the_kind() {
        let (_tmp, f, _rx) = setup(false);
        let (old, entry) = f.rename(&f.shown.join("a.board"), "A.board").unwrap();
        assert_eq!((old, entry.name.as_str()), (f.shown.join("a.board"), "A.board"));
        f.rename(&f.shown.join("docs"), "Docs").unwrap();
        assert_eq!(names(&f, "").iter().map(|n| n.0.as_str()).collect::<Vec<_>>(), ["A.board", "Docs"]);
        // Another file in different case is still another file.
        fs::write(f.shown.join("b.board"), "b").unwrap();
        if f.shown.join("B.BOARD").exists() {
            assert!(f.rename(&f.shown.join("A.board"), "B.board").is_err());
            assert_eq!(fs::read_to_string(f.shown.join("b.board")).unwrap(), "b");
        }
        assert!(f.rename(&f.shown.join("A.board"), "A.md").unwrap_err().contains(".board"));
        assert!(f.rename(&f.shown.join("A.board"), "A").is_err());
        assert_eq!(f.rename(&f.shown.join("Docs/note.md"), "note.markdown").unwrap().1.kind, "markdown");
        assert_eq!(f.rename(&f.shown.join("Docs"), "v2.md").unwrap().1.kind, "folder");
        assert_eq!(f.rename(&f.shown.join("v2.md"), "plain").unwrap().1.kind, "folder");
    }

    #[test]
    fn moves_between_folders_but_not_into_itself() {
        let (_tmp, f, _rx) = setup(false);
        let (old, entry) = f.move_to(&f.shown.join("a.board"), &f.shown.join("docs/deep")).unwrap();
        assert_eq!((old, PathBuf::from(entry.path)), (f.shown.join("a.board"), f.shown.join("docs/deep/a.board")));
        for to in ["docs", "docs/deep"] {
            assert!(f.move_to(&f.shown.join("docs"), &f.shown.join(to)).unwrap_err().contains("into itself"));
        }
        // Moving to where it already is changes nothing.
        assert_eq!(f.move_to(&f.shown.join("docs/note.md"), &f.shown.join("docs")).unwrap().1.name, "note.md");
        assert!(f.move_to(&f.shown.join("gone.md"), &f.shown.join("docs")).unwrap_err().contains("no longer exists"));
    }

    #[test]
    fn approval_follows_a_move_and_ends_in_the_trash() {
        let state = AppState::default();
        let p = |s: &str| PathBuf::from(s);
        for path in ["/w/docs/a.md", "/w/docs/deep/b.md", "/w/docs2/c.md"] {
            state.approve(&p(path));
        }
        state.follow(&p("/w/docs"), Some(&p("/w/new")));
        state.follow(&p("/w/docs2/c.md"), Some(&p("/w/d.md")));
        let all = || { let mut v: Vec<_> = state.approved.lock().unwrap().iter().map(|p| text(p)).collect(); v.sort(); v };
        assert_eq!(all(), ["/w/d.md", "/w/new/a.md", "/w/new/deep/b.md"]);
        state.follow(&p("/w/new"), None);
        assert_eq!(all(), ["/w/d.md"]);
    }

    /// Waits until `dir` is reported, and returns everything reported until then.
    fn wait_for(rx: &Receiver<Vec<String>>, dir: &Path) -> Vec<String> {
        let mut seen = vec![];
        while !seen.contains(&text(dir)) {
            seen.extend(rx.recv_timeout(Duration::from_secs(10)).unwrap_or_else(|_| panic!("no change reported for {dir:?}, saw {seen:?}")));
        }
        seen
    }

    #[test]
    fn reports_changes_in_listed_folders_only() {
        // `true` is how Linux watches.
        for watch_each in [false, true] {
            let (_tmp, f, rx) = setup(watch_each);
            f.list(&f.shown).unwrap();
            // Let events from creating the folder pass.
            std::thread::sleep(Duration::from_millis(900));
            while rx.try_recv().is_ok() {}

            fs::write(f.shown.join("docs/deep/x.md"), "").unwrap();
            fs::write(f.shown.join(".DS_Store"), "").unwrap();
            assert!(rx.recv_timeout(Duration::from_millis(900)).is_err(), "unlisted folders and hidden files are quiet");

            f.list(&f.shown.join("docs/deep")).unwrap();
            for i in 0..200 {
                fs::write(f.shown.join(format!("docs/deep/{i}.md")), "").unwrap();
            }
            let seen = wait_for(&rx, &f.shown.join("docs/deep"));
            assert!(seen.len() < 10, "200 files arrive as a few reports: {}", seen.len());
            fs::rename(f.shown.join("a.board"), f.shown.join("b.board")).unwrap();
            wait_for(&rx, &f.shown);
        }
    }

    #[test]
    fn lists_a_large_folder_quickly() {
        let (_tmp, f, _rx) = setup(false);
        for i in 0..5000 {
            fs::write(f.shown.join(format!("docs/{i}.md")), "").unwrap();
        }
        let start = std::time::Instant::now();
        assert_eq!(f.list(&f.shown.join("docs")).unwrap().len(), 5002);
        assert!(start.elapsed() < Duration::from_secs(5), "{:?}", start.elapsed());
    }

    /// Uses the real trash, so it only runs when asked for, on a folder of your choice.
    /// `OPENFOLD_TRASH_DIR=/Volumes/scratch cargo test trashes -- --ignored`
    #[test]
    #[ignore]
    fn trashes_instead_of_deleting() {
        let base = std::env::var("OPENFOLD_TRASH_DIR").expect("set OPENFOLD_TRASH_DIR");
        let root = tempfile::tempdir_in(base).unwrap();
        fs::create_dir(root.path().join("docs")).unwrap();
        fs::write(root.path().join("docs/trashed-note.md"), "keep me").unwrap();
        let f = Folder::open(root.path(), false, |_| {}).unwrap();
        assert_eq!(f.trash(&root.path().join("docs/trashed-note.md")).unwrap(), root.path().join("docs/trashed-note.md"));
        assert!(!root.path().join("docs/trashed-note.md").exists() && root.path().join("docs").exists());
        assert!(f.trash(&root.path().join("docs/trashed-note.md")).is_err());
    }
}
