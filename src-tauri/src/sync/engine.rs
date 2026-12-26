//! Keeps one workspace and one folder of the library the same.
//!
//! What both sides last agreed on is kept in `Folder::items`, by the id the cloud gives a file. Comparing the disk with
//! it tells what changed here, and `changes` of the server tells what changed there. A run brings the changes of the
//! cloud to the disk first and then sends those of the disk. What the cloud reported is kept in `Folder::pending` until
//! it is on the disk, so a run can stop anywhere and the next one goes on.
//!
//! Nothing here deletes for good: files go to the trash of the system, and the cloud has one too. What was changed on
//! both sides stays twice.

use super::client::{Client, CloudFile, Failure, Workspace, MAX_DOCUMENT, MAX_FILE};
use super::now;
use crate::files::{self, file_name};
use crate::workspace::{check_name, is_noise, relocate, rename_new};
use crate::Reply;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs;
use std::io::{ErrorKind, Read};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};
use unicode_normalization::UnicodeNormalization;

/// A hidden file in every synced folder. It says which one it is, so the folder is known after it was renamed or moved,
/// and an empty folder that took its place is not mistaken for one whose files were all deleted.
const MARK: &str = ".openpleat-sync";
/// A file is sent once nothing has changed it for this long,
pub const QUIET: Duration = Duration::from_secs(2);
/// or after this long when it never comes to rest, as a board does while somebody draws and it saves itself.
const RESTLESS: Duration = Duration::from_secs(15);
/// What was refused is tried again after this long.
const AGAIN: Duration = Duration::from_secs(5 * 60);
/// The cloud forgets after 30 days what was deleted. After a longer pause than this, everything is compared.
const FORGETS: u64 = 20 * 24 * 60 * 60 * 1000;
const CONFLICTS_KEPT: usize = 50;

/// Enough of a file on the disk to notice a change without reading it.
#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Default)]
pub struct Seen {
    size: u64,
    /// Nanoseconds since 1970. 0 in `Item` when the disk only keeps coarse times, so the file is read once more.
    time: i64,
    /// The number of the file on its disk, which stays when it is renamed. 0 where there is none.
    node: u64,
}

impl Seen {
    fn of(meta: &fs::Metadata) -> Seen {
        #[cfg(unix)]
        {
            use std::os::unix::fs::MetadataExt;
            Seen { size: if meta.is_dir() { 0 } else { meta.len() }, time: if meta.is_dir() { 0 } else { nanos(meta.mtime(), meta.mtime_nsec()) }, node: meta.ino() }
        }
        #[cfg(not(unix))]
        {
            let time = meta.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_nanos() as i64);
            Seen { size: if meta.is_dir() { 0 } else { meta.len() }, time: if meta.is_dir() { 0 } else { time }, node: 0 }
        }
    }

    fn at(path: &Path) -> Option<Seen> {
        fs::symlink_metadata(path).ok().filter(|m| !m.is_symlink()).map(|m| Seen::of(&m))
    }

    /// On a disk with coarse times another change could follow within the same tick.
    fn kept(self) -> Seen {
        if self.time % 10_000_000 == 0 { Seen { time: 0, ..self } } else { self }
    }
}

#[cfg(unix)]
fn nanos(seconds: i64, rest: i64) -> i64 {
    seconds.saturating_mul(1_000_000_000).saturating_add(rest)
}

/// A file or folder as both sides last had it.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
struct Item {
    parent: Option<String>,
    name: String,
    /// The name on this disk, which can be spelled in another Unicode form.
    local: String,
    folder: bool,
    version: Option<String>,
    seen: Seen,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Conflict {
    /// Inside the folder.
    pub path: String,
    pub at: u64,
}

/// Everything known about one synced folder. Kept in a file of its own.
#[derive(Serialize, Deserialize, Default)]
#[serde(default)]
pub struct Folder {
    /// Where it was last, from the library on, with / between the names.
    pub path: String,
    /// What `MARK` in it says.
    pub mark: String,
    /// Sync was just switched on: what is missing here is downloaded and never deleted in the cloud.
    pub fresh: bool,
    seq: u64,
    fetched: u64,
    items: BTreeMap<String, Item>,
    /// Changes in the cloud that are not on this disk yet, by id.
    pending: BTreeMap<String, CloudFile>,
    /// The version that was last sent for a path. When the answer got lost, it tells our own change from one of others.
    sent: BTreeMap<String, String>,
    pub conflicts: Vec<Conflict>,
    #[serde(skip)]
    pub root: Option<PathBuf>,
    #[serde(skip)]
    memory: Memory,
}

/// What is only worth knowing while the app runs.
#[derive(Default)]
struct Memory {
    hashes: HashMap<String, (Seen, String)>,
    /// Files that change right now: what they looked like, since when, and when the first change was seen.
    restless: HashMap<String, (Seen, Instant, Instant)>,
    /// How many files are missing here, and since when it is that many.
    gone: Option<(usize, Instant)>,
    /// What the server or this disk did not take, and why.
    refused: HashMap<String, (Seen, Instant, String)>,
    skipped: HashMap<String, (u64, Instant, String)>,
    /// The end of the last run that looked at everything.
    looked: Option<Instant>,
    notes: Vec<String>,
    hint: Option<String>,
    touched: BTreeSet<PathBuf>,
    /// The fingerprint of the file this is kept in.
    stored: String,
}

pub struct Job<'a> {
    pub cloud: &'a Client,
    pub workspace: &'a Workspace,
    pub library: &'a Path,
    /// Named in conflict copies.
    pub person: &'a str,
    pub trash: &'a (dyn Fn(&Path) -> Reply<()> + Send + Sync),
    /// Called before anything is sent or received.
    pub busy: &'a (dyn Fn() + Send + Sync),
    pub quiet: Duration,
    /// Ask the cloud for changes. Otherwise only those of the disk are sent.
    pub fetch: bool,
    /// Something on the disk may have changed.
    pub look: bool,
}

#[derive(Debug, Default)]
pub struct Outcome {
    /// What could not be synced, for the person.
    pub notes: Vec<String>,
    /// Something worth knowing that needs no action.
    pub hint: Option<String>,
    /// When to come back for a file that was still changing.
    pub wait: Option<Duration>,
}

#[derive(Debug)]
pub enum Stop {
    Cloud(Failure),
    /// A reason on this computer. Two sentences: what is wrong, and what to do.
    Here(String),
}

impl From<Failure> for Stop {
    fn from(f: Failure) -> Stop {
        Stop::Cloud(f)
    }
}

type Done<T> = Result<T, Stop>;

fn here(text: impl Into<String>) -> Stop {
    Stop::Here(text.into())
}

/// Desktop systems take names for the same when they differ in case or Unicode form, and so does the cloud.
fn key(path: &str) -> String {
    path.nfc().collect::<String>().to_lowercase()
}

fn plain(name: &str) -> String {
    name.nfc().collect()
}

fn join(parent: &str, name: &str) -> String {
    if parent.is_empty() { name.into() } else { format!("{parent}/{name}") }
}

fn parent_of(path: &str) -> &str {
    path.rsplit_once('/').map_or("", |(parent, _)| parent)
}

fn last(path: &str) -> &str {
    path.rsplit_once('/').map_or(path, |(_, name)| name)
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn sha256(data: &[u8]) -> String {
    hex(&Sha256::digest(data))
}

fn hash_file(path: &Path) -> std::io::Result<String> {
    let (mut file, mut hash, mut buffer) = (fs::File::open(path)?, Sha256::new(), vec![0; 256 * 1024]);
    loop {
        match file.read(&mut buffer)? {
            0 => return Ok(hex(&hash.finalize())),
            n => hash.update(&buffer[..n]),
        }
    }
}

/// Splits off the ending, which decides what kind of document a file is.
fn split(name: &str) -> (&str, &str) {
    name.rfind('.').filter(|i| *i > 0).map_or((name, ""), |i| name.split_at(i))
}

fn cut(text: &str, bytes: usize) -> &str {
    let mut end = text.len().min(bytes);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

/// “Note (conflict, Maya 2026-12-26 14.03).md”
fn conflict_name(name: &str, person: &str, folder: bool) -> String {
    let (stem, ending) = if folder { (name, "") } else { split(name) };
    let person: String = person.chars().filter(|c| !c.is_control() && !"/\\:<>\"|?*".contains(*c)).collect();
    let person = cut(person.trim(), 40).trim();
    let time = jiff::ZonedDateTime::now().strftime("%Y-%m-%d %H.%M");
    let tail = format!(" (conflict, {} {time}){ending}", if person.is_empty() { "this computer" } else { person });
    // The cloud takes 200 bytes, and a number may follow.
    format!("{}{tail}", cut(stem, 195_usize.saturating_sub(tail.len()).max(1)).trim_end())
}

fn numbered(name: &str, n: usize, folder: bool) -> String {
    let (stem, ending) = if folder { (name, "") } else { split(name) };
    if n < 2 { name.into() } else { format!("{stem} {n}{ending}") }
}

/// Whether a folder is the one with this mark, and really a folder.
fn marked(path: &Path, mark: &str) -> bool {
    fs::symlink_metadata(path).is_ok_and(|m| m.is_dir()) && fs::read_to_string(path.join(MARK)).is_ok_and(|text| text.lines().next() == Some(mark))
}

fn find_marked(dir: &Path, inside: &str, mark: &str, depth: usize, found: &mut Vec<String>) {
    for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
        let Ok(name) = entry.file_name().into_string() else { continue };
        if is_noise(&name) || !entry.file_type().is_ok_and(|t| t.is_dir()) {
            continue;
        }
        let path = join(inside, &name);
        if marked(&entry.path(), mark) {
            found.push(path);
        } else if depth > 0 {
            find_marked(&entry.path(), &path, mark, depth - 1, found);
        }
    }
}

impl Folder {
    pub fn load(file: &Path, mark: &str) -> Folder {
        let mut folder: Folder = fs::read(file).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        folder.mark = mark.into();
        folder
    }

    /// Writes only when something is different, because this is called after every run.
    pub fn save(&mut self, file: &Path) -> Reply<()> {
        let json = serde_json::to_vec(self).map_err(|e| e.to_string())?;
        let version = files::version_of(&json);
        if version != self.memory.stored {
            if let Some(dir) = file.parent() {
                fs::create_dir_all(dir).map_err(|e| files::explain(&e))?;
            }
            files::write_atomic(file, &json)?;
            self.memory.stored = version;
        }
        Ok(())
    }

    /// Finds the folder in the library: where it was, or wherever its mark went. None when it is gone.
    pub fn locate(&mut self, library: &Path) -> Option<PathBuf> {
        let there = |path: &str| library.join(path.split('/').collect::<PathBuf>());
        let known = !self.path.is_empty() && self.path.split('/').all(|p| !p.is_empty() && p != "." && p != "..");
        if !known || !marked(&there(&self.path), &self.mark) {
            let mut found = Vec::new();
            find_marked(library, "", &self.mark, 4, &mut found);
            // Two of them are a folder and its copy, and nobody can tell which one is meant.
            let [path] = found.as_slice() else {
                self.root = None;
                return None;
            };
            self.path = path.clone();
        }
        self.root = Some(there(&self.path));
        self.root.clone()
    }

    /// Makes a folder with the name of the workspace. One that already holds something is never used.
    pub fn make(library: &Path, workspace: &str, mark: &str) -> Reply<Folder> {
        let clean: String = plain(workspace).chars().map(|c| if c.is_control() || "/\\:<>\"|?*".contains(c) { '-' } else { c }).collect();
        let clean = cut(clean.trim_matches([' ', '.']), 120).trim_end_matches([' ', '.']);
        let name = if check_name(clean).is_ok() { clean } else { "Workspace" };
        for n in 1.. {
            let name = numbered(name, n, true);
            let path = library.join(&name);
            match fs::create_dir(&path) {
                Ok(()) => {}
                Err(e) if e.kind() == ErrorKind::AlreadyExists => {
                    let empty = fs::symlink_metadata(&path).is_ok_and(|m| m.is_dir()) && fs::read_dir(&path).is_ok_and(|mut d| d.all(|e| e.is_ok_and(|e| e.file_name() == ".DS_Store")));
                    if !empty {
                        continue;
                    }
                }
                Err(e) => return Err(format!("The folder “{name}” could not be made. {}", files::explain(&e))),
            }
            fs::write(path.join(MARK), format!("{mark}\nOpenpleat knows by this file that the folder is synced. Leave it here.\n")).map_err(|e| format!("The folder “{name}” could not be used. {}", files::explain(&e)))?;
            return Ok(Folder { path: name, mark: mark.into(), root: Some(path), ..Folder::default() });
        }
        unreachable!()
    }

    /// The person asked for another try.
    pub fn retry(&mut self) {
        self.memory.refused.clear();
        self.memory.skipped.clear();
        self.memory.looked = None;
    }

    /// Why a change of the cloud was not taken, as long as there is no reason to try again.
    fn skipped(&self, file: &CloudFile) -> Option<&String> {
        self.memory.skipped.get(&file.id).filter(|(seq, at, _)| *seq == file.seq && at.elapsed() < AGAIN).map(|(_, _, why)| why)
    }

    /// Folders on the disk in which something changed since the last call.
    pub fn touched(&mut self) -> BTreeSet<PathBuf> {
        std::mem::take(&mut self.memory.touched)
    }

    /// An item whose folder is unknown can't be placed. Dropping it and listing the cloud again puts that right.
    fn mend(&mut self) {
        loop {
            let lost: Vec<String> = self.items.iter().filter(|(_, i)| i.parent.as_ref().is_some_and(|p| !self.items.get(p).is_some_and(|p| p.folder))).map(|(id, _)| id.clone()).collect();
            if lost.is_empty() {
                return;
            }
            self.seq = 0;
            lost.iter().for_each(|id| drop(self.items.remove(id)));
        }
    }

    /// An item and everything in it, outermost first.
    fn within(&self, id: &str) -> Vec<String> {
        let mut children: HashMap<&str, Vec<&String>> = HashMap::new();
        for (child, item) in &self.items {
            if let Some(parent) = &item.parent {
                children.entry(parent).or_default().push(child);
            }
        }
        let (mut all, mut known, mut i) = (vec![id.to_owned()], HashSet::from([id.to_owned()]), 0);
        while i < all.len() {
            for child in children.get(all[i].as_str()).into_iter().flatten() {
                if known.insert((*child).clone()) {
                    all.push((*child).clone());
                }
            }
            i += 1;
        }
        all
    }
}

#[derive(Clone, Debug)]
struct Found {
    /// With the spelling of this disk.
    path: String,
    folder: bool,
    seen: Seen,
    /// When anything about the file last changed, also when its own time says otherwise, as in a copy.
    #[cfg_attr(windows, allow(dead_code))]
    changed: i64,
}

#[derive(Default)]
struct Disk {
    all: BTreeMap<String, Found>,
    /// Links, unreadable folders and names the cloud can't have. Neither synced nor missing.
    off: BTreeSet<String>,
    notes: Vec<String>,
}

impl Disk {
    fn scan(root: &Path, known: &HashSet<String>) -> Done<Disk> {
        let mut disk = Disk::default();
        let mut todo = vec![String::new()];
        while let Some(dir) = todo.pop() {
            let entries = match fs::read_dir(root.join(&dir)) {
                Ok(entries) => entries,
                Err(e) if dir.is_empty() => return Err(here(format!("“{}” could not be read. {}", file_name(root), files::explain(&e)))),
                Err(e) if e.kind() == ErrorKind::NotFound => { disk.all.remove(&key(&dir)); continue }
                Err(e) => {
                    disk.notes.push(format!("“{dir}” is not synced. {}", files::explain(&e)));
                    disk.off.insert(key(&dir));
                    continue;
                }
            };
            let mut names = Vec::new();
            for entry in entries {
                let entry = entry.map_err(|e| here(format!("“{}” could not be read. {}", file_name(root), files::explain(&e))))?;
                match entry.file_name().into_string() {
                    Ok(name) if is_noise(&name) => {}
                    Ok(name) => names.push((name, entry)),
                    Err(name) => disk.notes.push(format!("“{}” is not synced. Its name is not valid text.", name.to_string_lossy())),
                }
            }
            // Of two names that only differ in case, the one that is synced already comes first.
            names.sort_by_cached_key(|(name, _)| (!known.contains(&join(&dir, name)), name.clone()));
            for (name, entry) in names {
                let path = join(&dir, &name);
                let k = key(&path);
                let Ok(meta) = entry.metadata() else { continue };
                if disk.all.contains_key(&k) {
                    disk.notes.push(format!("“{path}” is not synced. Another file there has the same name in other letters."));
                    continue;
                }
                if !meta.is_dir() && !meta.is_file() {
                    disk.off.insert(k);
                } else if let Err(e) = check_name(&name) {
                    disk.notes.push(format!("“{path}” is not synced. {e}"));
                    disk.off.insert(k);
                } else if meta.is_dir() && fs::symlink_metadata(root.join(&path).join(MARK)).is_ok() {
                    disk.notes.push(format!("“{path}” is not synced here. It is, or was copied from, the folder of a workspace itself."));
                    disk.off.insert(k);
                } else {
                    #[cfg(unix)]
                    let changed = { use std::os::unix::fs::MetadataExt; nanos(meta.mtime(), meta.mtime_nsec()).max(nanos(meta.ctime(), meta.ctime_nsec())) };
                    #[cfg(not(unix))]
                    let changed = 0;
                    if meta.is_dir() {
                        todo.push(path.clone());
                    }
                    disk.all.insert(k, Found { path, folder: meta.is_dir(), seen: Seen::of(&meta), changed });
                }
            }
        }
        // A folder that could not be read takes what is known about it out of the comparison.
        let off = &disk.off;
        disk.all.retain(|k, _| !off.contains(k));
        Ok(disk)
    }

    fn is_off(&self, key: &str) -> bool {
        let mut part = key;
        while !part.is_empty() {
            if self.off.contains(part) {
                return true;
            }
            part = parent_of(part);
        }
        false
    }

    fn inside<'a>(&'a self, folder: &str) -> impl Iterator<Item = (&'a String, &'a Found)> + 'a {
        let start = format!("{folder}/");
        let end = start.clone();
        self.all.range(start..).take_while(move |(k, _)| k.starts_with(&end))
    }
}

/// What became of a change from the cloud.
enum Took {
    Done,
    /// Something else has to happen first.
    Wait,
    Skip(String),
}

enum Room {
    Free,
    /// What is there already is the same, or was sent by us.
    Same { ours: bool },
    Wait,
    Skip(String),
}

struct Run<'a> {
    job: &'a Job<'a>,
    f: &'a mut Folder,
    root: PathBuf,
    disk: Disk,
    /// Where each item is on the disk, and which item each path is.
    at: HashMap<String, String>,
    who: HashMap<String, String>,
    out: Outcome,
    /// Another round is needed, beginning with what the cloud has now.
    again: bool,
    fetched: bool,
}

/// Brings both sides together as far as possible now. May be dropped at any time: what was done is noted in the folder.
pub async fn run(job: &Job<'_>, f: &mut Folder) -> Done<Outcome> {
    f.mend();
    let Some(root) = f.locate(job.library) else {
        let name = if f.path.is_empty() { &job.workspace.name } else { last(&f.path) };
        return Err(here(format!("The folder “{name}” is not in your library any more. Put it back, or switch sync of “{}” off and on to download it again.", job.workspace.name)));
    };
    let mut run = Run { job, f, root, disk: Disk::default(), at: HashMap::new(), who: HashMap::new(), out: Outcome::default(), again: false, fetched: false };
    let look = job.look || run.f.fresh || run.f.memory.looked.is_none_or(|t| t.elapsed() > AGAIN);
    // Something sent without an answer: what the cloud has now tells whether it arrived.
    let fetch = job.fetch || run.f.seq == 0 || !run.f.sent.is_empty();
    for round in 0..3 {
        run.again = false;
        if fetch || round > 0 {
            run.fetch().await?;
        }
        if round == 0 && !look && run.f.pending.values().all(|p| run.f.skipped(p).is_some()) {
            return Ok(Outcome { notes: run.f.memory.notes.clone(), hint: run.f.memory.hint.clone(), ..Outcome::default() });
        }
        run.f.memory.looked = None;
        run.out.notes.clear();
        run.look()?;
        if run.f.fresh {
            run.start_over().await?;
        }
        run.guard()?;
        run.receive().await?;
        if job.workspace.role == "viewer" {
            run.only_look()?;
        } else {
            run.send(round == 2).await?;
        }
        if !run.again {
            break;
        }
    }
    let mut out = run.out;
    let mut known = HashSet::new();
    out.notes.retain(|n| known.insert(n.clone()));
    f.memory.looked = (out.wait.is_none()).then(Instant::now);
    (f.memory.notes, f.memory.hint) = (out.notes.clone(), out.hint.clone());
    Ok(out)
}

impl Run<'_> {
    fn note(&mut self, text: String) {
        self.out.notes.push(text);
    }

    /// The full path of something in the folder. Refuses when a link is on the way, which could lead anywhere.
    fn full(&self, path: &str) -> Reply<PathBuf> {
        let mut full = self.root.clone();
        let (parents, name) = (parent_of(path), last(path));
        for part in parents.split('/').filter(|p| !p.is_empty()) {
            full.push(part);
            if !fs::symlink_metadata(&full).is_ok_and(|m| m.is_dir()) {
                return Err(format!("“{parents}” is not a folder on this computer any more."));
            }
        }
        full.push(name);
        Ok(full)
    }

    fn touch(&mut self, path: &str) {
        self.f.memory.touched.insert(self.root.join(parent_of(path)));
    }

    // ---- What the cloud has

    async fn fetch(&mut self) -> Done<()> {
        let full = self.f.seq == 0 || now().saturating_sub(self.f.fetched) > FORGETS;
        let mut since = if full { 0 } else { self.f.seq };
        let mut there = HashSet::new();
        loop {
            let changes = self.job.cloud.changes(&self.job.workspace.id, since).await?;
            for file in changes.files {
                if file.workspace != self.job.workspace.id || file.id.is_empty() {
                    continue;
                }
                if !file.deleted {
                    there.insert(file.id.clone());
                }
                self.heard(file);
            }
            if changes.seq < since {
                // The server was put back to an earlier time.
                self.f.seq = 0;
                self.again = true;
                return Ok(());
            }
            if changes.more && changes.seq == since {
                return Err(Failure::Offline.into());
            }
            since = changes.seq;
            if !changes.more {
                break;
            }
        }
        if full {
            self.f.pending.retain(|id, _| there.contains(id));
            let gone: Vec<String> = self.f.items.keys().filter(|id| !there.contains(*id)).cloned().collect();
            gone.iter().for_each(|id| self.heard_deleted(id));
        }
        // To the day is enough for `FORGETS`, and saves writing the state after every question.
        if full || since != self.f.seq || now().saturating_sub(self.f.fetched) > 24 * 60 * 60 * 1000 {
            self.f.fetched = now();
        }
        (self.f.seq, self.fetched) = (since, true);
        Ok(())
    }

    fn heard(&mut self, file: CloudFile) {
        let news = match self.f.items.get(&file.id) {
            Some(item) => file.deleted || item.parent != file.parent || item.name != file.name || !item.folder && item.version != file.version,
            None => !file.deleted,
        };
        if news { self.f.pending.insert(file.id.clone(), file); } else { self.f.pending.remove(&file.id); }
    }

    fn heard_deleted(&mut self, id: &str) {
        if let Some(item) = self.f.items.get(id) {
            let kind = if item.folder { "folder" } else { "other" };
            let file = CloudFile { id: id.into(), workspace: self.job.workspace.id.clone(), parent: item.parent.clone(), name: item.name.clone(), kind: kind.into(), size: 0, version: None, seq: 0, deleted: true };
            self.f.pending.insert(id.into(), file);
        }
    }

    // ---- What the disk has

    fn look(&mut self) -> Done<()> {
        let known = self.f.items.keys().filter_map(|id| self.usual(id)).collect();
        self.disk = Disk::scan(&self.root, &known)?;
        // The folder may have gone while it was read.
        if !marked(&self.root, &self.f.mark) {
            return Err(here(format!("The folder “{}” is being moved. Sync goes on when it is back.", last(&self.f.path))));
        }
        self.place();
        Ok(())
    }

    /// Where an item belongs according to what both sides last had.
    fn usual(&self, id: &str) -> Option<String> {
        let (mut names, mut id) = (Vec::new(), id);
        loop {
            let item = self.f.items.get(id)?;
            names.push(item.local.as_str());
            match &item.parent {
                Some(parent) if names.len() < 200 => id = parent,
                Some(_) => return None,
                None => break,
            }
        }
        names.reverse();
        Some(names.join("/"))
    }

    fn claim(&mut self, id: &str, key: String) {
        self.who.insert(key.clone(), id.into());
        self.at.insert(id.into(), key);
    }

    /// Finds every item on the disk: at its place, or by the number or the content of the file where that changed.
    fn place(&mut self) {
        self.at.clear();
        self.who.clear();
        let mut children: HashMap<Option<&str>, Vec<&String>> = HashMap::new();
        for (id, item) in &self.f.items {
            children.entry(item.parent.as_deref()).or_default().push(id);
        }
        let mut order: Vec<String> = Vec::new();
        let mut todo: Vec<&String> = children.get(&None).cloned().unwrap_or_default();
        while let Some(id) = todo.pop() {
            order.push(id.clone());
            todo.extend(children.get(&Some(id.as_str())).into_iter().flatten());
        }
        // Without their folder, which `start_over` can leave out for a moment.
        let known: HashSet<&String> = order.iter().collect();
        let rest: Vec<String> = self.f.items.keys().filter(|id| !known.contains(id)).cloned().collect();
        order.extend(rest);

        let numbers = |disk: &Disk, folder: bool| -> HashMap<u64, String> { disk.all.iter().filter(|(_, f)| f.folder == folder && f.seen.node != 0).map(|(k, f)| (f.seen.node, k.clone())).collect() };
        let folders = numbers(&self.disk, true);
        loop {
            for id in &order {
                if self.at.contains_key(id) {
                    continue;
                }
                let item = &self.f.items[id];
                let parent = match &item.parent {
                    None => "",
                    Some(p) => match self.at.get(p) { Some(k) => k, None => continue },
                };
                let k = join(parent, &key(&item.local));
                if !self.who.contains_key(&k) && self.disk.all.get(&k).is_some_and(|f| f.folder == item.folder) {
                    self.claim(id, k);
                }
            }
            let mut found = false;
            for id in &order {
                let item = &self.f.items[id];
                if !item.folder || self.at.contains_key(id) {
                    continue;
                }
                if let Some(k) = folders.get(&item.seen.node).filter(|k| !self.who.contains_key(*k)).cloned() {
                    self.claim(id, k);
                    found = true;
                }
            }
            if !found {
                break;
            }
        }
        let missing: Vec<String> = order.into_iter().filter(|id| !self.at.contains_key(id) && !self.f.items[id].folder).collect();
        if missing.is_empty() {
            return;
        }
        // A document that got another ending is a new file for the cloud, which keeps the kind of a document.
        let fits = |item: &Item, k: &str| { let kind = files::kind_of(Path::new(&item.name)); kind.is_none() || kind == files::kind_of(Path::new(k)) };
        let files = numbers(&self.disk, false);
        for id in &missing {
            let item = &self.f.items[id];
            if let Some(k) = files.get(&item.seen.node).filter(|k| !self.who.contains_key(*k) && fits(item, k)).cloned() {
                self.claim(id, k);
            }
        }
        // Empty files are all alike, so their content says nothing.
        let mut by_size: HashMap<u64, Vec<String>> = HashMap::new();
        for (k, f) in &self.disk.all {
            if !f.folder && f.seen.size > 0 && !self.who.contains_key(k) {
                by_size.entry(f.seen.size).or_default().push(k.clone());
            }
        }
        for same_name in [true, false] {
            for id in &missing {
                let (item, size) = (self.f.items[id].clone(), self.f.items[id].seen.size);
                if self.at.contains_key(id) {
                    continue;
                }
                for k in by_size.get(&size).cloned().unwrap_or_default() {
                    if !self.who.contains_key(&k) && fits(&item, &k) && (last(&k) == key(&item.local)) == same_name && self.hash(&k).ok() == item.version {
                        self.claim(id, k);
                        break;
                    }
                }
            }
        }
    }

    fn hash(&mut self, key: &str) -> Reply<String> {
        let found = &self.disk.all[key];
        if let Some((seen, hash)) = self.f.memory.hashes.get(key) {
            if *seen == found.seen {
                return Ok(hash.clone());
            }
        }
        let hash = hash_file(&self.full(&found.path)?).map_err(|e| files::explain(&e))?;
        self.f.memory.hashes.insert(key.into(), (found.seen, hash.clone()));
        Ok(hash)
    }

    /// The version of an item as it is on the disk now.
    fn mine(&mut self, id: &str, key: &str) -> Reply<String> {
        let (item, seen) = (&self.f.items[id], self.disk.all[key].seen);
        if let Some(version) = item.version.as_ref().filter(|_| item.seen == seen) {
            return Ok(version.clone());
        }
        let hash = self.hash(key)?;
        if let Some(item) = self.f.items.get_mut(id).filter(|i| i.version.as_ref() == Some(&hash)) {
            item.seen = seen.kept();
        }
        Ok(hash)
    }

    fn missing(&self) -> Vec<String> {
        let off = |id: &str| self.usual(id).is_some_and(|p| self.disk.is_off(&key(&p)));
        self.f.items.keys().filter(|id| !self.at.contains_key(*id) && !self.f.pending.get(*id).is_some_and(|p| p.deleted) && !off(id)).cloned().collect()
    }

    /// So many files don't vanish by intention, so nobody else loses them because of it.
    fn guard(&self) -> Done<()> {
        let files = self.f.items.values().filter(|i| !i.folder).count();
        let gone = self.missing().iter().filter(|id| !self.f.items[*id].folder).count();
        if self.job.workspace.role == "viewer" || gone <= 10 || gone * 2 <= files {
            return Ok(());
        }
        Err(here(format!("{gone} of {files} files are gone from “{}” on this computer. Nothing was deleted in the cloud. Put them back, or switch sync of this workspace off and on to download them again.", last(&self.f.path))))
    }

    /// Sync was switched on for a folder that was synced before. What is missing in it is not a wish to delete it.
    async fn start_over(&mut self) -> Done<()> {
        for id in self.missing() {
            self.f.items.remove(&id);
        }
        self.f.seq = 0;
        self.fetch().await?;
        self.f.fresh = false;
        self.place();
        Ok(())
    }

    // ---- From the cloud to the disk

    async fn receive(&mut self) -> Done<()> {
        let mut force = false;
        loop {
            let before = self.f.pending.len();
            let mut todo: Vec<CloudFile> = self.f.pending.values().filter(|p| !p.deleted).cloned().collect();
            todo.sort_by_key(|p| (!p.folder(), p.seq));
            let mut waiting = 0;
            for file in todo {
                // Something before it may have settled this one too.
                if self.f.pending.get(&file.id) != Some(&file) {
                    continue;
                }
                if let Some(why) = self.f.skipped(&file).cloned() {
                    self.out.notes.push(why);
                    continue;
                }
                match self.take(&file, force).await? {
                    Took::Done => {
                        self.f.pending.remove(&file.id);
                        self.f.memory.skipped.remove(&file.id);
                    }
                    Took::Wait => waiting += 1,
                    Took::Skip(why) => {
                        self.f.memory.skipped.insert(file.id.clone(), (file.seq, Instant::now(), why.clone()));
                        self.note(why);
                    }
                }
            }
            if waiting == 0 || force && self.f.pending.len() == before {
                break;
            }
            force = self.f.pending.len() == before;
        }
        let gone: Vec<String> = self.f.pending.values().filter(|p| p.deleted).map(|p| p.id.clone()).collect();
        for id in gone {
            self.remove(&id)?;
        }
        if self.fetched {
            self.f.sent.clear();
        }
        Ok(())
    }

    /// Puts one change of the cloud on the disk.
    async fn take(&mut self, file: &CloudFile, force: bool) -> Done<Took> {
        if let Err(e) = check_name(&file.name) {
            return Ok(Took::Skip(format!("“{}” can’t be kept on this computer. {e}", cut(&file.name, 100))));
        }
        let mut item = self.f.items.get(&file.id).cloned();
        if file.size > MAX_FILE || item.as_ref().is_some_and(|i| i.folder != file.folder()) || !file.folder() && file.version.is_none() {
            return Ok(Took::Skip(format!("“{}” can’t be downloaded. The cloud describes it in a way this app does not understand.", file.name)));
        }
        let place = self.at.get(&file.id).cloned();
        if let (Some(known), None) = (&item, &place) {
            if self.usual(&file.id).is_some_and(|p| self.disk.is_off(&key(&p))) {
                return Ok(Took::Skip(format!("“{}” is not updated. On this computer it is a link, or can’t be read.", file.name)));
            }
            if file.folder() || file.version == known.version {
                // It was deleted here and only its place changed there, so the deletion holds. It is sent later.
                if file.parent.as_ref().is_some_and(|p| !self.f.items.contains_key(p)) {
                    return Ok(Took::Wait);
                }
                if let Some(item) = self.f.items.get_mut(&file.id) {
                    (item.parent, item.name, item.local) = (file.parent.clone(), file.name.clone(), file.name.clone());
                }
                return Ok(Took::Done);
            }
            // Deleted here and changed there: the change wins, so the file comes back.
            self.f.items.remove(&file.id);
            item = None;
        }
        let parent = match &file.parent {
            None => String::new(),
            Some(p) => match self.room_of(p)? {
                Some(k) => self.disk.all[&k].path.clone(),
                None => return Ok(Took::Wait),
            },
        };
        let target = join(&parent, &file.name);
        let goal = key(&target);

        if let (Some(known), Some(place)) = (&mut item, &place) {
            if known.parent != file.parent || known.name != file.name {
                let from = self.disk.all[place].path.clone();
                if from != target {
                    if goal.starts_with(&format!("{place}/")) {
                        // Here the outer folder went into the inner one, and there it was the other way round.
                        if force {
                            self.put_back(file.parent.as_deref())?;
                        }
                        return Ok(Took::Wait);
                    }
                    if goal != *place {
                        match self.clear(&goal, &target, None, force)? {
                            Room::Wait | Room::Same { .. } => return Ok(Took::Wait),
                            Room::Skip(why) => return Ok(Took::Skip(why)),
                            Room::Free => {}
                        }
                    }
                    if let Err(e) = self.full(&from).and_then(|a| Ok((a, self.full(&target)?))).and_then(|(a, b)| relocate(&a, &b)) {
                        return Ok(Took::Skip(format!("“{}” could not be renamed to “{}”. {e}", last(&from), file.name)));
                    }
                    self.touch(&from);
                    self.touch(&target);
                }
                known.parent = file.parent.clone();
                known.name = file.name.clone();
                known.local = file.name.clone();
                self.f.items.insert(file.id.clone(), known.clone());
                if from != target {
                    self.look()?;
                }
            }
        } else {
            let seen = |k: &str, run: &Self| run.disk.all[k].seen;
            match self.clear(&goal, &target, Some(file), force)? {
                Room::Wait => return Ok(Took::Wait),
                Room::Skip(why) => return Ok(Took::Skip(why)),
                Room::Same { ours } => {
                    let local = last(&self.disk.all[&goal].path).to_owned();
                    let seen = if ours { Seen { time: 0, ..seen(&goal, self) } } else { seen(&goal, self).kept() };
                    self.f.items.insert(file.id.clone(), Item { parent: file.parent.clone(), name: file.name.clone(), local, folder: file.folder(), version: file.version.clone(), seen });
                    self.claim(&file.id, goal);
                    return Ok(Took::Done);
                }
                Room::Free => {}
            }
            if file.folder() {
                let made = self.full(&target).and_then(|p| fs::create_dir(p).map_err(|e| files::explain(&e)));
                if let Err(e) = made {
                    return Ok(Took::Skip(format!("The folder “{}” could not be made. {e}", file.name)));
                }
                self.arrived(file, &target, None);
                return Ok(Took::Done);
            }
        }
        if file.folder() || item.as_ref().is_some_and(|i| i.version == file.version) {
            return Ok(Took::Done);
        }

        // The content. Where the item is now, it can have moved by the lines above.
        let place = item.as_ref().and_then(|_| self.at.get(&file.id).cloned());
        let mut edited = false;
        if let Some(place) = &place {
            let mine = match self.mine(&file.id, place) {
                Ok(mine) => mine,
                Err(e) => return Ok(Took::Skip(format!("“{}” is not updated. {e}", file.name))),
            };
            let same = Some(&mine) == file.version.as_ref();
            if same || self.f.sent.get(place) == file.version.as_ref() {
                let seen = self.disk.all[place].seen;
                if let Some(item) = self.f.items.get_mut(&file.id) {
                    item.version = file.version.clone();
                    item.seen = if same { seen.kept() } else { Seen { time: 0, ..seen } };
                }
                return Ok(Took::Done);
            }
            edited = item.as_ref().is_some_and(|i| i.version.as_ref() != Some(&mine));
        }
        (self.job.busy)();
        let (data, version) = match self.job.cloud.content(&self.job.workspace.id, &file.id, file.size).await {
            Ok(got) => got,
            Err(Failure::Refused { code, .. }) if code == "not-found" => {
                // Deleted since the list was made. The next one says so.
                self.again = true;
                return Ok(Took::Wait);
            }
            Err(Failure::Refused { code, message, .. }) if code == "too-large" => return Ok(Took::Skip(format!("“{}” can’t be downloaded. {message}", file.name))),
            Err(e) => return Err(e.into()),
        };
        if sha256(&data) != version {
            return Ok(Took::Skip(format!("“{}” did not arrive whole. It is tried again later.", file.name)));
        }
        let target = place.as_ref().map_or(target, |p| self.disk.all[p].path.clone());
        let failed = |e: String| Took::Skip(format!("“{}” could not be written. {e}", file.name));
        let full = match self.full(&target) {
            Ok(full) => full,
            Err(e) => return Ok(failed(e)),
        };
        let written = match &place {
            Some(place) if !edited => {
                // The download took time, and somebody may have gone on working here.
                let seen = self.disk.all[place].seen;
                files::write_atomic_if(&full, &data, || Seen::at(&full) == Some(seen))
            }
            Some(place) => {
                // Forgotten first, or a stop right here would make the copy look like the file under a new name.
                if let Some(item) = self.f.items.get_mut(&file.id) {
                    item.seen = Seen::default();
                }
                self.aside(place, true)?;
                self.who.retain(|_, id| *id != file.id);
                files::write_new(&full, &data)
            }
            None => files::write_new(&full, &data),
        };
        match written {
            Ok(true) => {
                self.arrived(file, &target, Some(version));
                Ok(Took::Done)
            }
            Ok(false) => {
                self.look()?;
                self.again = true;
                Ok(Took::Wait)
            }
            Err(e) => Ok(failed(e)),
        }
    }

    /// Notes something that was just written.
    fn arrived(&mut self, file: &CloudFile, path: &str, version: Option<String>) {
        let seen = Seen::at(&self.root.join(path)).unwrap_or_default();
        self.disk.all.insert(key(path), Found { path: path.into(), folder: version.is_none(), seen, changed: 0 });
        self.f.items.insert(file.id.clone(), Item { parent: file.parent.clone(), name: file.name.clone(), local: last(path).into(), folder: version.is_none(), version, seen: if file.folder() { seen } else { seen.kept() } });
        self.claim(&file.id, key(path));
        self.f.sent.remove(&key(path));
        self.touch(path);
    }

    /// Where the folder with this id is on the disk. One that was deleted here is made again, because something is new in it.
    fn room_of(&mut self, id: &str) -> Done<Option<String>> {
        let Some(item) = self.f.items.get(id).filter(|i| i.folder).cloned() else { return Ok(None) };
        if let Some(k) = self.at.get(id) {
            return Ok(Some(k.clone()));
        }
        let parent = match &item.parent {
            None => String::new(),
            Some(p) => match self.room_of(p)? { Some(k) => self.disk.all[&k].path.clone(), None => return Ok(None) },
        };
        let path = join(&parent, &item.local);
        let k = key(&path);
        if self.disk.is_off(&k) || !matches!(self.clear(&k, &path, None, false)?, Room::Free) {
            return Ok(None);
        }
        if !self.full(&path).is_ok_and(|p| fs::create_dir(p).is_ok()) {
            return Ok(None);
        }
        let seen = Seen::at(&self.root.join(&path)).unwrap_or_default();
        if let Some(item) = self.f.items.get_mut(id) {
            item.seen = seen;
        }
        self.disk.all.insert(k.clone(), Found { path: path.clone(), folder: true, seen, changed: 0 });
        self.claim(id, k.clone());
        self.touch(&path);
        Ok(Some(k))
    }

    /// Makes sure that nothing is in the way at a path. `file` is given when it could already be what is there.
    fn clear(&mut self, goal: &str, target: &str, file: Option<&CloudFile>, force: bool) -> Done<Room> {
        if self.disk.is_off(goal) {
            return Ok(Room::Skip(format!("“{target}” can’t be downloaded. A link or something that is not synced has that name on this computer.")));
        }
        if !self.disk.all.contains_key(goal) {
            if fs::symlink_metadata(self.root.join(target)).is_err() {
                return Ok(Room::Free);
            }
            // It appeared since the last look.
            self.look()?;
            if !self.disk.all.contains_key(goal) {
                return Ok(Room::Skip(format!("“{target}” can’t be downloaded. Something else has that name on this computer.")));
            }
        }
        if let Some(other) = self.who.get(goal).cloned() {
            if let Some(news) = self.f.pending.get(&other).cloned() {
                if news.deleted {
                    self.remove(&other)?;
                    return Ok(Room::Wait);
                }
                let moves = self.f.items.get(&other).is_some_and(|i| i.parent != news.parent || i.name != news.name);
                if moves {
                    if force {
                        // Two that swap their names. One steps aside for a moment.
                        self.aside(goal, false)?;
                        return Ok(Room::Free);
                    }
                    return Ok(Room::Wait);
                }
            }
            // It was moved here on this computer, while the cloud gave the name to something else.
            self.aside(goal, true)?;
            return Ok(Room::Free);
        }
        if let Some(file) = file {
            let there = self.disk.all[goal].folder;
            if there && file.folder() {
                return Ok(Room::Same { ours: false });
            }
            if !there && !file.folder() {
                match self.hash(goal) {
                    Ok(hash) if Some(&hash) == file.version.as_ref() => return Ok(Room::Same { ours: false }),
                    Ok(_) if self.f.sent.get(goal) == file.version.as_ref() => return Ok(Room::Same { ours: true }),
                    Ok(_) => {}
                    Err(e) => return Ok(Room::Skip(format!("“{target}” can’t be downloaded. {e}"))),
                }
            }
        }
        self.aside(goal, true)?;
        Ok(Room::Free)
    }

    /// Gives something on this disk another name, so that nothing is overwritten.
    fn aside(&mut self, k: &str, conflict: bool) -> Done<()> {
        let found = self.disk.all[k].clone();
        let name = if conflict { conflict_name(last(&found.path), self.job.person, found.folder) } else { last(&found.path).into() };
        let from = self.full(&found.path).map_err(here)?;
        for n in if conflict { 1 } else { 2 }.. {
            let path = join(parent_of(&found.path), &numbered(&name, n, found.folder));
            let to = self.full(&path).map_err(here)?;
            match rename_new(&from, &to) {
                Err(e) if e.kind() == ErrorKind::AlreadyExists => continue,
                Err(e) if e.kind() == ErrorKind::NotFound => break,
                Err(e) => return Err(here(format!("“{}” is in the way and could not be renamed. {}", found.path, files::explain(&e)))),
                Ok(()) => {}
            }
            self.touch(&path);
            if conflict {
                self.f.conflicts.insert(0, Conflict { path: path.clone(), at: now() });
                self.f.conflicts.truncate(CONFLICTS_KEPT);
            }
            if found.folder {
                return self.look();
            }
            self.disk.all.remove(k);
            let new = key(&path);
            if let Some(id) = self.who.remove(k) {
                self.claim(&id, new.clone());
            }
            self.disk.all.insert(new, Found { path, ..found });
            return Ok(());
        }
        self.look()
    }

    /// Undoes moves that were made here for a folder and those around it, because the cloud has them the other way round.
    fn put_back(&mut self, id: Option<&str>) -> Done<()> {
        let mut next = id.map(str::to_owned);
        while let Some(id) = next {
            let Some(item) = self.f.items.get(&id) else { break };
            next = item.parent.clone();
            let (Some(k), Some(usual)) = (self.at.get(&id).cloned(), self.usual(&id)) else { continue };
            let from = self.disk.all[&k].path.clone();
            if key(&usual) == k || key(&usual).starts_with(&format!("{k}/")) {
                continue;
            }
            if self.full(&from).and_then(|a| Ok((a, self.full(&usual)?))).and_then(|(a, b)| relocate(&a, &b)).is_ok() {
                self.again = true;
                return self.look();
            }
        }
        Ok(())
    }

    fn drop_item(&mut self, id: &str) {
        self.f.items.remove(id);
        if self.f.pending.get(id).is_some_and(|p| p.deleted) {
            self.f.pending.remove(id);
        }
        if let Some(k) = self.at.remove(id) {
            self.who.remove(&k);
        }
    }

    /// Something was deleted in the cloud. It goes to the trash here, unless it was changed on this computer.
    fn remove(&mut self, id: &str) -> Done<()> {
        if !self.f.items.contains_key(id) {
            self.f.pending.remove(id);
            return Ok(());
        }
        let all = self.f.within(id);
        if self.f.items[id].folder {
            self.look()?;
            if let Some(k) = self.at.get(id).cloned() {
                let inside: Vec<(String, bool)> = self.disk.inside(&k).map(|(k, f)| (k.clone(), f.folder)).collect();
                let whole = !self.disk.off.iter().any(|o| o.starts_with(&format!("{k}/")))
                    && inside.iter().all(|(k, folder)| self.who.get(k).cloned().is_some_and(|own| all.contains(&own) && (*folder || self.untouched(&own, k))));
                if whole && self.trash(&k) {
                    all.iter().for_each(|id| if self.at.get(id).is_none_or(|at| *at == k || at.starts_with(&format!("{k}/"))) { self.drop_item(id) });
                }
            }
        }
        // What is left: a single file, or a folder with something in it that has to stay.
        for id in all.iter().rev() {
            let Some(item) = self.f.items.get(id).cloned() else { continue };
            let Some(k) = self.at.get(id).cloned() else { self.drop_item(id); continue };
            if item.folder {
                // Only goes when it is empty by now.
                let _ = self.full(&self.disk.all[&k].path).map(fs::remove_dir);
            } else if self.untouched(id, &k) && !self.trash(&k) {
                // Still there, so it is tried again with the next run.
                continue;
            }
            self.drop_item(id);
        }
        // What could not go to the trash has lost its folder now, and counts as a new file.
        for id in &all {
            if self.f.items.get(id).is_some_and(|i| i.parent.as_ref().is_some_and(|p| !self.f.items.contains_key(p))) {
                self.f.items.remove(id);
            }
        }
        if all.len() > 1 { self.look() } else { Ok(()) }
    }

    fn untouched(&mut self, id: &str, k: &str) -> bool {
        self.mine(id, k).ok().is_some_and(|mine| Some(&mine) == self.f.items[id].version.as_ref())
    }

    /// Checks once more that it is what was looked at, then moves it to the trash.
    fn trash(&mut self, k: &str) -> bool {
        let found = self.disk.all[k].clone();
        let Ok(path) = self.full(&found.path) else { return false };
        if Seen::at(&path) != Some(found.seen) {
            self.again = true;
            return false;
        }
        match (self.job.trash)(&path) {
            Ok(()) => {
                self.touch(&found.path);
                let inside: Vec<String> = self.disk.inside(k).map(|(k, _)| k.clone()).collect();
                inside.iter().map(String::as_str).chain([k]).for_each(|k| drop(self.disk.all.remove(k)));
                true
            }
            Err(e) => {
                self.note(format!("“{}” was deleted in the cloud, but is still here. {e}", found.path));
                false
            }
        }
    }

    // ---- From the disk to the cloud

    /// Whether a file has come to rest, so nothing half written is sent.
    fn settled(&mut self, k: &str) -> bool {
        let (found, now) = (&self.disk.all[k], Instant::now());
        let entry = self.f.memory.restless.entry(k.into()).or_insert((found.seen, now, now));
        if entry.0 != found.seen {
            (entry.0, entry.1) = (found.seen, now);
        }
        #[cfg(unix)]
        let old = (super::now() as i64).saturating_mul(1_000_000).saturating_sub(found.changed) >= self.job.quiet.as_nanos() as i64;
        // The times of a copy that is still being made can be old there.
        #[cfg(not(unix))]
        let old = false;
        // Only documents are saved in one step and over and over. Anything else that keeps changing is not finished.
        let long = files::kind_of(Path::new(&found.path)).is_some() && now - entry.2 >= RESTLESS;
        if old || long || now - entry.1 >= self.job.quiet {
            self.f.memory.restless.remove(k);
            return true;
        }
        self.out.wait = Some(self.job.quiet);
        false
    }

    /// Repeats why something was refused, as long as it is the same and that was not long ago.
    fn refused(&mut self, k: &str) -> bool {
        let seen = self.disk.all[k].seen;
        let Some((was, at, why)) = self.f.memory.refused.get(k) else { return false };
        let still = *was == seen && at.elapsed() < AGAIN;
        if still {
            self.out.notes.push(why.clone());
        }
        still
    }

    fn refuse(&mut self, k: &str, why: String) {
        self.f.memory.refused.insert(k.into(), (self.disk.all[k].seen, Instant::now(), why.clone()));
        self.note(why);
    }

    /// Sorts out what the server did not accept. Only an error that concerns everything ends the run.
    fn problem(&mut self, k: &str, id: Option<&str>, e: Failure, final_round: bool) -> Done<()> {
        let path = self.disk.all[k].path.clone();
        match e {
            Failure::Refused { code, message, file } => match code.as_str() {
                "conflict" | "not-found" | "name-taken" if final_round => self.refuse(k, format!("“{path}” could not be sent. {message}")),
                "conflict" | "name-taken" => {
                    if let Some(file) = file.filter(|f| Some(f.id.as_str()) == id) {
                        self.heard(*file);
                    }
                    self.again = true;
                }
                "not-found" => {
                    if let Some(id) = id {
                        self.heard_deleted(id);
                    }
                    self.again = true;
                }
                "bad-name" | "bad-request" | "too-large" | "too-many" => self.refuse(k, format!("“{path}” could not be sent. {message}")),
                _ => return Err(Failure::Refused { code, message, file }.into()),
            },
            e => return Err(e.into()),
        }
        Ok(())
    }

    async fn send(&mut self, final_round: bool) -> Done<()> {
        self.look()?;
        let notes = std::mem::take(&mut self.disk.notes);
        self.out.notes.extend(notes);
        let ws = self.job.workspace.id.clone();
        let keys: Vec<String> = self.disk.all.keys().cloned().collect();
        for k in keys {
            let Found { path, folder, seen, .. } = self.disk.all[&k].clone();
            let parent = match parent_of(&k) {
                "" => None,
                // Its folder could not be sent, so it has no place yet.
                p => match self.who.get(p) { Some(id) => Some(id.clone()), None => continue },
            };
            let name = plain(last(&path));
            let id = self.who.get(&k).cloned();
            if let Some(id) = &id {
                if self.f.pending.contains_key(id) {
                    continue;
                }
                let item = self.f.items[id].clone();
                if item.parent != parent || plain(&item.name) != name {
                    if self.refused(&k) {
                        continue;
                    }
                    (self.job.busy)();
                    let (rename, to) = ((plain(&item.name) != name).then_some(name.as_str()), (item.parent != parent).then_some(parent.as_deref()));
                    match self.job.cloud.rename(&ws, id, rename, to).await {
                        Ok(file) => {
                            if let Some(item) = self.f.items.get_mut(id) {
                                (item.parent, item.name) = (parent.clone(), file.name);
                            }
                        }
                        Err(e) => {
                            self.problem(&k, Some(id), e, final_round)?;
                            continue;
                        }
                    }
                }
                if let Some(item) = self.f.items.get_mut(id) {
                    item.local = last(&path).into();
                    if folder {
                        item.seen = seen;
                    }
                }
                if folder {
                    continue;
                }
                match self.mine(id, &k) {
                    Ok(mine) if Some(&mine) == item.version.as_ref() => {
                        self.f.memory.restless.remove(&k);
                        continue;
                    }
                    Ok(_) => {}
                    Err(e) => {
                        self.note(format!("“{path}” is not synced. {e}"));
                        continue;
                    }
                }
            }
            if self.refused(&k) {
                continue;
            }
            if folder {
                (self.job.busy)();
                match self.job.cloud.create(&ws, &name, parent.as_deref(), None).await {
                    Ok(file) => {
                        self.f.items.insert(file.id.clone(), Item { parent, name: file.name, local: last(&path).into(), folder, version: None, seen });
                        self.claim(&file.id, k);
                    }
                    Err(e) => self.problem(&k, None, e, final_round)?,
                }
                continue;
            }
            let (limit, words) = if files::kind_of(Path::new(&path)).is_some() { (MAX_DOCUMENT, "A document can have at most 25 MB in the cloud.") } else { (MAX_FILE, "A file can have at most 95 MB in the cloud.") };
            if seen.size > limit {
                self.note(format!("“{path}” is too large to sync. {words}"));
                continue;
            }
            if !self.settled(&k) {
                continue;
            }
            let full = match self.full(&path) {
                Ok(full) => full,
                Err(_) => { self.again = true; continue }
            };
            let data = match fs::read(&full) {
                Ok(data) if Seen::at(&full) == Some(seen) => data,
                // It changed while it was read.
                Ok(_) => { self.out.wait = Some(self.job.quiet); continue }
                Err(e) => { self.note(format!("“{path}” is not synced. {}", files::explain(&e))); continue }
            };
            let version = sha256(&data);
            self.f.sent.insert(k.clone(), version.clone());
            (self.job.busy)();
            let answer = match &id {
                Some(id) => {
                    let was = self.f.items[id].version.clone().unwrap_or_default();
                    self.job.cloud.put(&ws, id, &was, data).await
                }
                None => self.job.cloud.create(&ws, &name, parent.as_deref(), Some(data)).await,
            };
            match answer {
                Ok(file) => {
                    self.f.sent.remove(&k);
                    self.f.items.insert(file.id.clone(), Item { parent, name: file.name.clone(), local: last(&path).into(), folder, version: Some(version.clone()), seen: seen.kept() });
                    self.claim(&file.id, k);
                    if file.version.as_ref() != Some(&version) {
                        // People have the document open, and theirs went into it as well. The result comes back.
                        self.heard(file);
                        self.again = true;
                    }
                }
                Err(e) => {
                    // A lost answer leaves open whether it arrived. Every other one says that it did not.
                    if !matches!(e, Failure::Offline) {
                        self.f.sent.remove(&k);
                    }
                    self.problem(&k, id.as_deref(), e, final_round)?;
                }
            }
        }
        self.send_deletions().await
    }

    async fn send_deletions(&mut self) -> Done<()> {
        let missing: HashSet<String> = self.missing().into_iter().filter(|id| !self.f.pending.contains_key(id)).collect();
        if missing.is_empty() {
            self.f.memory.gone = None;
            return Ok(());
        }
        self.guard()?;
        // Some programs save by deleting a file and writing it again, and a large folder takes a while to go.
        let since = match self.f.memory.gone {
            Some((count, since)) if count == missing.len() => since,
            _ => Instant::now(),
        };
        self.f.memory.gone = Some((missing.len(), since));
        if since.elapsed() < self.job.quiet {
            self.out.wait = Some(self.job.quiet);
            return Ok(());
        }
        if !self.fetched {
            // Somebody may have changed one of them, and then it has to come back instead.
            self.again = true;
            return Ok(());
        }
        let order: Vec<String> = self.f.items.iter().filter(|(id, i)| missing.contains(*id) && !i.parent.as_ref().is_some_and(|p| missing.contains(p))).map(|(id, _)| id.clone()).collect();
        let mut todo: Vec<String> = order;
        while let Some(id) = todo.pop() {
            let all = self.f.within(&id);
            if all.iter().all(|i| missing.contains(i)) {
                (self.job.busy)();
                let version = self.f.items[&id].version.clone();
                match self.job.cloud.delete(&self.job.workspace.id, &id, version.as_deref()).await {
                    // Changed there just now, so it comes back instead.
                    Err(Failure::Refused { code, file: Some(file), .. }) if code == "conflict" => {
                        self.heard(*file);
                        self.again = true;
                        continue;
                    }
                    r => r?,
                }
                all.iter().for_each(|i| self.drop_item(i));
            } else {
                // Something in it is still wanted, so the folder stays and only the rest goes.
                todo.extend(all.into_iter().skip(1).filter(|i| missing.contains(i) && self.f.items[i].parent.as_deref() == Some(id.as_str())));
            }
        }
        self.f.memory.gone = None;
        Ok(())
    }

    /// A viewer can't send anything. What was changed here stays, and is mentioned.
    fn only_look(&mut self) -> Done<()> {
        self.look()?;
        let mut count = self.missing().len();
        let files: Vec<(String, Found)> = self.disk.all.iter().map(|(k, f)| (k.clone(), f.clone())).collect();
        for (k, found) in files {
            count += match self.who.get(&k).cloned() {
                None => 1,
                Some(id) => usize::from(self.usual(&id).map(|p| key(&p)) != Some(k.clone()) || !found.folder && !self.untouched(&id, &k)),
            };
        }
        let name = &self.job.workspace.name;
        self.out.hint = (count > 0).then(|| format!("You can only view “{name}”. What you changed in its folder stays on this computer ({count} {}).", if count == 1 { "item" } else { "items" }));
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn conflict_copies_keep_the_ending_and_get_a_safe_name() {
        let name = conflict_name("Plan.v2.board", "Maya / Ops: x", false);
        assert!(name.starts_with("Plan.v2 (conflict, Maya  Ops x 20") && name.ends_with(").board"), "{name}");
        assert_eq!(check_name(&name), Ok(()));
        assert!(conflict_name("Folder.v2", "", true).starts_with("Folder.v2 (conflict, this computer 20"));
        assert!(conflict_name(&format!("{}.md", "é".repeat(120)), &"ü".repeat(90), false).len() <= 195);
        assert_eq!((numbered("a.b.md", 2, false).as_str(), numbered("a.b", 3, true).as_str()), ("a.b 2.md", "a.b 3"));
    }

    #[test]
    fn folders_never_merge_with_what_is_there() {
        let library = tempfile::tempdir().unwrap();
        let make = |name: &str, mark: &str| Folder::make(library.path(), name, mark).unwrap().path;
        fs::create_dir(library.path().join("Team")).unwrap();
        // An empty folder is as good as a new one.
        assert_eq!(make("Team", "a"), "Team");
        assert_eq!(make("Team", "b"), "Team 2");
        for (name, folder) in [("a/b: c", "a-b- c"), ("..", "Workspace"), ("CON", "Workspace 2"), ("", "Workspace 3"), (" x. ", "x")] {
            assert_eq!(make(name, "c"), folder);
        }
    }
}
