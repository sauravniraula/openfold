//! Documents opened lately, kept on this side so the page can only reopen what the user has opened before.

use crate::{data_dir, files, AppState, Reply};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager, State};

const KEPT: usize = 20;
const SHOWN: usize = 8;
static WRITING: Mutex<()> = Mutex::new(());

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
struct Opened {
    path: PathBuf,
    /// Milliseconds since 1970.
    opened: u64,
}

#[derive(Serialize)]
pub struct Recent {
    path: String,
    name: String,
    kind: &'static str,
    folder: String,
    opened: u64,
}

fn read(file: &Path) -> Vec<Opened> {
    std::fs::read(file).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

/// Puts a document at the top. A list that cannot be read starts over.
fn add(file: &Path, path: &Path, now: u64) -> Reply<()> {
    let _one_at_a_time = WRITING.lock().unwrap();
    let mut all = read(file);
    all.retain(|o| o.path != path);
    all.insert(0, Opened { path: path.into(), opened: now });
    all.truncate(KEPT);
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir).map_err(|e| files::explain(&e))?;
    }
    files::write_atomic(file, &serde_json::to_vec(&all).map_err(|e| e.to_string())?)
}

/// Entries inside a folder that moved keep working.
pub fn follow(file: &Path, from: &Path, to: &Path) {
    let _one_at_a_time = WRITING.lock().unwrap();
    let mut all = read(file);
    for o in &mut all {
        if let Ok(inner) = o.path.strip_prefix(from) {
            o.path = to.join(inner);
        }
    }
    // The list is a convenience, so failing to update it stops nothing.
    let _ = serde_json::to_vec(&all).map(|b| files::write_atomic(file, &b));
}

/// Files that were moved or deleted are left out, but come back if the file does, on an external disk for example.
fn shown(all: Vec<Opened>, home: Option<&Path>) -> Vec<Recent> {
    let known = all.into_iter().filter_map(|o| Some((files::kind_of(&o.path)?, o))).filter(|(_, o)| o.path.is_file());
    known.take(SHOWN).map(|(kind, o)| {
        let dir = o.path.parent().unwrap_or(&o.path);
        let folder = match home.and_then(|h| dir.strip_prefix(h).ok()) {
            Some(rest) if rest.as_os_str().is_empty() => "~".into(),
            Some(rest) => Path::new("~").join(rest).to_string_lossy().into_owned(),
            None => dir.to_string_lossy().into_owned(),
        };
        Recent { path: o.path.to_string_lossy().into_owned(), name: files::file_name(&o.path), kind, folder, opened: o.opened }
    }).collect()
}

fn list(app: &AppHandle) -> Reply<PathBuf> {
    Ok(data_dir(app)?.join("recent.json"))
}

#[tauri::command]
pub async fn recent_files(app: AppHandle) -> Reply<Vec<Recent>> {
    Ok(shown(read(&list(&app)?), app.path().home_dir().ok().as_deref()))
}

/// Remembers a document the page has open and returns the new list.
#[tauri::command]
pub async fn note_recent(app: AppHandle, state: State<'_, AppState>, path: String) -> Reply<Vec<Recent>> {
    let path = state.allowed(Some(path)).ok_or("Not allowed")?;
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64;
    add(&list(&app)?, &path, now)?;
    recent_files(app).await
}

#[tauri::command]
pub async fn open_recent(app: AppHandle, path: PathBuf) -> Reply<Option<files::OpenedFile>> {
    if !read(&list(&app)?).iter().any(|o| o.path == path) {
        return Err("Not allowed".into());
    }
    Ok(crate::load(&app, vec![path]).pop())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn keeps_the_latest_first_without_repeats_or_missing_files() {
        let dir = tempfile::tempdir().unwrap();
        let (file, home) = (dir.path().join("settings/recent.json"), dir.path().join("home"));
        std::fs::create_dir_all(home.join("notes")).unwrap();
        let at = |n: &str| home.join(n);
        for n in ["a.md", "notes/b.html", "c.board"] {
            std::fs::write(at(n), "").unwrap();
        }
        for (i, n) in ["a.md", "notes/b.html", "gone.md", "c.board", "a.md"].iter().enumerate() {
            add(&file, &at(n), i as u64).unwrap();
        }
        let seen: Vec<_> = shown(read(&file), Some(&home)).into_iter().map(|r| (r.name, r.kind, r.folder, r.opened)).collect();
        let row = |n: &str, k, f: &str, o| (n.to_string(), k, f.to_string(), o);
        assert_eq!(seen, [row("a.md", "markdown", "~", 4), row("c.board", "canvas", "~", 3), row("b.html", "html", "~/notes", 1)]);

        for i in 0..KEPT + 5 {
            add(&file, &at(&format!("{i}.md")), 10).unwrap();
        }
        assert_eq!(read(&file).len(), KEPT);
        std::fs::write(&file, "not json").unwrap();
        assert!(read(&file).is_empty());
        add(&file, &at("a.md"), 1).unwrap();
        assert_eq!(read(&file).len(), 1);
    }
}
