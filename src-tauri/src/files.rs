use crate::workspace::rename_new;
use serde::Serialize;
use std::collections::hash_map::{DefaultHasher, RandomState};
use std::fs;
use std::hash::{BuildHasher, Hasher};
use std::io::{self, ErrorKind, Write};
use std::path::{Path, PathBuf};

const MAX_BYTES: u64 = 200 * 1024 * 1024;

#[derive(Serialize, Clone, Debug)]
pub struct OpenedFile {
    pub path: String,
    pub name: String,
    pub kind: &'static str,
    pub content: String,
    /// Fingerprint of the bytes on disk. The page sends it back when saving, so changes made by someone else are noticed.
    pub version: String,
}

pub fn kind_of(path: &Path) -> Option<&'static str> {
    match path.extension()?.to_str()?.to_lowercase().as_str() {
        "md" | "markdown" => Some("markdown"),
        "html" | "htm" => Some("html"),
        "board" => Some("canvas"),
        _ => None,
    }
}

pub fn extensions(kind: &str) -> &'static [&'static str] {
    match kind {
        "markdown" => &["md", "markdown"],
        "html" => &["html", "htm"],
        _ => &["board"],
    }
}

pub fn file_name(path: &Path) -> String {
    path.file_name().unwrap_or_default().to_string_lossy().into_owned()
}

pub fn version_of(bytes: &[u8]) -> String {
    let mut hash = DefaultHasher::new();
    hash.write(bytes);
    format!("{:x}-{:016x}", bytes.len(), hash.finish())
}

/// Whether the file no longer holds what the document was opened from. Finding exactly what is about
/// to be written is no conflict, and a deleted file is simply written again.
pub fn changed_since(path: &Path, version: &str, next: &[u8]) -> bool {
    fs::read(path).is_ok_and(|now| now != next && version_of(&now) != version)
}

/// Why auto save must leave the file alone. Only a person can decide about these.
pub fn refuse_quietly(path: &Path, version: &str, next: &[u8]) -> Option<String> {
    let name = file_name(path);
    if !path.exists() {
        return Some(format!("“{name}” was moved or deleted. Save it yourself to write it again."));
    }
    changed_since(path, version, next).then(|| format!("“{name}” was changed by another app. Save it yourself to choose which version to keep."))
}

/// One spelling per file, so a document reached through a link or in another case is not opened twice.
pub fn resolve(path: &Path) -> PathBuf {
    let full = fs::canonicalize(path).or_else(|_| {
        // A file that is about to be created: resolve its folder.
        let (dir, name) = (path.parent().unwrap_or(path), path.file_name().unwrap_or_default());
        fs::canonicalize(dir).map(|d| d.join(name))
    });
    let full = full.unwrap_or_else(|_| path.to_path_buf());
    // Windows answers `\\?\C:\…`, which people and other programs do not expect.
    #[cfg(windows)]
    if let Some(plain) = full.to_str().and_then(|s| s.strip_prefix(r"\\?\")).filter(|s| s.as_bytes().get(1) == Some(&b':')) {
        return PathBuf::from(plain);
    }
    full
}

/// System errors in words: "Permission denied (os error 13)" helps nobody.
pub fn explain(e: &io::Error) -> String {
    match e.kind() {
        ErrorKind::NotFound => "The file or its folder no longer exists.".into(),
        ErrorKind::PermissionDenied => "You don’t have permission, or the file is read-only.".into(),
        ErrorKind::ReadOnlyFilesystem => "This disk is read-only.".into(),
        ErrorKind::StorageFull => "The disk is full.".into(),
        ErrorKind::IsADirectory => "This is a folder.".into(),
        _ => e.to_string(),
    }
}

pub fn read_limited(path: &Path) -> Result<Vec<u8>, String> {
    let meta = fs::metadata(path).map_err(|e| explain(&e))?;
    if meta.is_dir() {
        return Err("This is a folder.".into());
    }
    if meta.len() > MAX_BYTES {
        return Err("This file is larger than 200 MB.".into());
    }
    fs::read(path).map_err(|e| explain(&e))
}

pub fn read_document(path: &Path) -> Result<OpenedFile, String> {
    let kind = kind_of(path).ok_or("Only Markdown, HTML and .board files can be opened.")?;
    let bytes = read_limited(path)?;
    let version = version_of(&bytes);
    let content = String::from_utf8(bytes).map_err(|_| "This file is not UTF-8 text. Convert it to UTF-8 in another editor, then open it again.")?;
    let content = content.strip_prefix('\u{feff}').map(str::to_owned).unwrap_or(content);
    Ok(OpenedFile { path: path.to_string_lossy().into_owned(), name: file_name(path), kind, content, version })
}

/// Writes next to the target and renames, so a crash never leaves a half-written document.
pub fn write_atomic(path: &Path, data: &[u8]) -> Result<(), String> {
    write_atomic_if(path, data, || true).map(drop)
}

/// The same, but `still` is asked right before the file is replaced. False when it said no, and then nothing has changed.
pub fn write_atomic_if(path: &Path, data: &[u8], still: impl Fn() -> bool) -> Result<bool, String> {
    // Follow symlinks so saving updates the real file instead of replacing the link.
    let target: PathBuf = fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let tmp = beside(&target);
    let write = || -> io::Result<bool> {
        // Starting from a copy keeps permissions and, on macOS, Finder tags. It also makes a
        // read-only file refuse the write, where a plain rename would replace it.
        if target.exists() {
            fs::copy(&target, &tmp)?;
        }
        let mut file = fs::OpenOptions::new().write(true).create(true).truncate(true).open(&tmp)?;
        file.write_all(data)?;
        file.sync_all()?;
        drop(file);
        if !still() {
            fs::remove_file(&tmp)?;
            return Ok(false);
        }
        fs::rename(&tmp, &target).map(|()| true)
    };
    write().map_err(|e| {
        let _ = fs::remove_file(&tmp);
        explain(&e)
    })
}

/// Writes a file that must not be there yet, in one step as well. False when something has the name.
pub fn write_new(path: &Path, data: &[u8]) -> Result<bool, String> {
    let tmp = beside(path);
    let write = || -> io::Result<()> {
        let mut file = fs::OpenOptions::new().write(true).create_new(true).open(&tmp)?;
        file.write_all(data)?;
        file.sync_all()?;
        drop(file);
        rename_new(&tmp, path)
    };
    write().map(|()| true).or_else(|e| {
        let _ = fs::remove_file(&tmp);
        if e.kind() == ErrorKind::AlreadyExists { Ok(false) } else { Err(explain(&e)) }
    })
}

/// A hidden name in the same folder, for a file that is not finished.
fn beside(target: &Path) -> PathBuf {
    let tag = RandomState::new().build_hasher().finish();
    target.with_file_name(format!(".{}.{tag:016x}.tmp", file_name(target)))
}

/// For secrets: only this user can read the file, from its first byte on. `write_atomic` is not used because a new
/// file would briefly have the default permissions.
pub fn write_private(path: &Path, data: &[u8]) -> io::Result<()> {
    let tmp = path.with_file_name(format!("{}.tmp", file_name(path)));
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    let _ = fs::remove_file(&tmp);
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut file = options.open(&tmp)?;
    file.write_all(data)?;
    file.sync_all()?;
    fs::rename(&tmp, path)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_supported_documents_only() {
        let dir = tempfile::tempdir().unwrap();
        let md = dir.path().join("note.MD");
        fs::write(&md, "\u{feff}# Hi").unwrap();
        let doc = read_document(&md).unwrap();
        assert_eq!((doc.kind, doc.content.as_str(), doc.name.as_str()), ("markdown", "# Hi", "note.MD"));
        let other = dir.path().join("a.exe");
        fs::write(&other, "x").unwrap();
        assert!(read_document(&other).is_err());
        let binary = dir.path().join("b.md");
        fs::write(&binary, [0xff, 0xfe, 0x00]).unwrap();
        assert!(read_document(&binary).unwrap_err().contains("UTF-8"));
        assert!(read_document(&dir.path().join("gone.md")).unwrap_err().contains("no longer exists"));
        fs::create_dir(dir.path().join("folder.md")).unwrap();
        assert_eq!(read_document(&dir.path().join("folder.md")).unwrap_err(), "This is a folder.");
    }

    #[test]
    fn notices_changes_made_by_someone_else() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.md");
        fs::write(&path, "\u{feff}one").unwrap();
        let doc = read_document(&path).unwrap();
        assert!(!changed_since(&path, &doc.version, b"mine"));
        fs::write(&path, "two").unwrap();
        assert!(changed_since(&path, &doc.version, b"mine"));
        assert!(!changed_since(&path, &doc.version, b"two"));
        assert!(refuse_quietly(&path, &doc.version, b"mine").unwrap().contains("another app"));
        assert_eq!(refuse_quietly(&path, &version_of(b"two"), b"mine"), None);
        fs::remove_file(&path).unwrap();
        assert!(refuse_quietly(&path, &doc.version, b"mine").unwrap().contains("deleted"));
        assert!(!changed_since(&path, &doc.version, b"mine"));
    }

    #[test]
    fn replaces_only_what_is_expected() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.md");
        assert!(write_new(&path, b"one").unwrap() && !write_new(&path, b"two").unwrap());
        assert!(!write_atomic_if(&path, b"three", || false).unwrap());
        assert_eq!(fs::read_to_string(&path).unwrap(), "one");
        assert!(write_atomic_if(&path, b"three", || true).unwrap());
        assert_eq!((fs::read_to_string(&path).unwrap().as_str(), fs::read_dir(dir.path()).unwrap().count()), ("three", 1));
    }

    #[cfg(unix)]
    #[test]
    fn saves_through_symlinks_and_keeps_permissions() {
        use std::os::unix::fs::{symlink, PermissionsExt};
        let dir = tempfile::tempdir().unwrap();
        let real = dir.path().join("real.md");
        let link = dir.path().join("link.md");
        fs::write(&real, "old").unwrap();
        fs::set_permissions(&real, fs::Permissions::from_mode(0o600)).unwrap();
        symlink(&real, &link).unwrap();
        write_atomic(&link, b"new").unwrap();
        assert_eq!(fs::read_to_string(&real).unwrap(), "new");
        assert!(fs::symlink_metadata(&link).unwrap().file_type().is_symlink());
        assert_eq!(fs::metadata(&real).unwrap().permissions().mode() & 0o777, 0o600);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 2);
    }

    #[cfg(unix)]
    #[test]
    fn a_read_only_file_is_not_replaced() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("locked.md");
        fs::write(&path, "keep").unwrap();
        fs::set_permissions(&path, fs::Permissions::from_mode(0o444)).unwrap();
        assert!(write_atomic(&path, b"new").unwrap_err().contains("read-only"));
        assert_eq!(fs::read_to_string(&path).unwrap(), "keep");
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn saving_keeps_finder_tags() {
        use std::process::Command;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("tagged.md");
        fs::write(&path, "old").unwrap();
        assert!(Command::new("xattr").args(["-w", "com.example.tag", "red"]).arg(&path).status().unwrap().success());
        write_atomic(&path, b"new").unwrap();
        let out = Command::new("xattr").args(["-p", "com.example.tag"]).arg(&path).output().unwrap();
        assert_eq!((String::from_utf8_lossy(&out.stdout).trim(), fs::read_to_string(&path).unwrap().as_str()), ("red", "new"));
    }

    #[cfg(unix)]
    #[test]
    fn links_resolve_to_one_path() {
        let dir = tempfile::tempdir().unwrap();
        let real = resolve(dir.path()).join("real.md");
        fs::write(&real, "x").unwrap();
        std::os::unix::fs::symlink(&real, dir.path().join("link.md")).unwrap();
        assert_eq!(resolve(&dir.path().join("link.md")), real);
        assert_eq!(resolve(&dir.path().join("new.md")), resolve(dir.path()).join("new.md"));
    }
}
