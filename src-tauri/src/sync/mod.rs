//! Keeps workspaces of the cloud in folders of the library. `engine.rs` compares and moves files, `client.rs` talks to
//! the server, `session.rs` signs in and keeps the session. This part decides when, and tells the page how it stands.
//!
//! The store of the sync is locked for as long as a run takes. Whoever wants to change something ends the run first,
//! which may stop at any point where it waits for the network, and starts it again afterwards.

mod client;
mod engine;
mod session;

use crate::{data_dir, files, library, workspace, Reply};
use client::{Client, Failure, Me, User, Workspace};
use engine::{Folder, Job, Outcome, Stop};
use notify_debouncer_mini::notify::{RecommendedWatcher, RecursiveMode};
use notify_debouncer_mini::{new_debouncer, DebouncedEventBatch, Debouncer};
use serde::{Deserialize, Serialize};
use session::{Place, Session};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_opener::OpenerExt;
use tokio::sync::{Notify, OwnedMutexGuard};
use tokio_util::sync::CancellationToken;
use url::Url;

/// How often the cloud is asked for changes, while the window shows and while it does not.
const POLL: (Duration, Duration) = (Duration::from_secs(10), Duration::from_secs(60));
const LONGEST_PAUSE: Duration = Duration::from_secs(5 * 60);
/// Names and roles of workspaces change rarely.
const LIST_AGE: Duration = Duration::from_secs(5 * 60);

/// Milliseconds since 1970.
fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

/// `SyncStatus` of `src/shared/cloud.ts`.
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    state: &'static str,
    user: Option<User>,
    #[serde(skip_serializing_if = "Option::is_none")]
    code: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    link: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    last_synced: Option<u64>,
    workspaces: Vec<Listed>,
    conflicts: Vec<Copy>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
struct Listed {
    #[serde(flatten)]
    workspace: Workspace,
    synced: bool,
    folder: Option<PathBuf>,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
struct Copy {
    path: PathBuf,
    at: u64,
}

/// Kept in `sync.json`. Never holds the session.
#[derive(Serialize, Deserialize, Default)]
#[serde(default)]
struct Saved {
    /// Who is signed in.
    user: Option<User>,
    synced: Option<u64>,
    /// By server and person, so nobody's folders are ever synced with the workspaces of somebody else.
    accounts: BTreeMap<String, Account>,
}

#[derive(Serialize, Deserialize, Default)]
#[serde(default)]
struct Account {
    /// As last heard, for when the app starts without a connection.
    workspaces: Vec<Workspace>,
    folders: BTreeMap<String, Chosen>,
}

#[derive(Serialize, Deserialize, Clone)]
struct Chosen {
    /// Names the file with the state of the folder, and is what the hidden file in the folder says.
    mark: String,
    on: bool,
}

#[derive(Default)]
struct Store {
    saved: Saved,
    token: Option<String>,
    /// The folders of the person who is signed in, by workspace.
    folders: BTreeMap<String, Folder>,
    listed: Option<Instant>,
    /// Runs in a row in which the server could not be used.
    failures: u32,
    state: Option<&'static str>,
    error: Option<String>,
    /// What `sync.json` holds.
    stored: Vec<u8>,
}

type Trash = Box<dyn Fn(&Path) -> Reply<()> + Send + Sync>;

/// What sync needs from the app.
struct Host {
    data: PathBuf,
    library: Box<dyn Fn() -> Reply<PathBuf> + Send + Sync>,
    trash: Trash,
    /// Tells the page how sync stands.
    show: Box<dyn Fn(&Status) + Send + Sync>,
    /// Tells the page in which folders files changed.
    touched: Box<dyn Fn(Vec<String>) + Send + Sync>,
    browse: Box<dyn Fn(&str) + Send + Sync>,
    visible: Box<dyn Fn() -> bool + Send + Sync>,
}

struct Core {
    host: Host,
    server: Reply<Url>,
    place: Place,
    store: Arc<tokio::sync::Mutex<Store>>,
    shown: Mutex<Status>,
    /// Ends the run that holds the store.
    stop: Mutex<CancellationToken>,
    /// The sign-in that waits for the browser.
    asking: Mutex<Option<CancellationToken>>,
    wake: Notify,
    /// The person asked for a run.
    hurry: AtomicBool,
    /// Something changed in a synced folder.
    changed: Arc<AtomicBool>,
    watcher: Mutex<Option<(Vec<PathBuf>, Debouncer<RecommendedWatcher>)>>,
    quiet: Duration,
    /// Shorter in tests.
    second: Duration,
}

pub struct Syncing(Arc<Core>);

/// Why a round over all folders ended.
enum Ended {
    /// `wait` is when a file that was still changing should be looked at again.
    Done { wait: Option<Duration> },
    Stopped,
}

impl Core {
    fn new(host: Host, server: Reply<Url>, place: Place) -> Arc<Core> {
        let shown = Status { state: "signed-out", user: None, code: None, link: None, error: None, last_synced: None, workspaces: vec![], conflicts: vec![] };
        Arc::new(Core { host, server, place, store: Default::default(), shown: Mutex::new(shown), stop: Default::default(), asking: Default::default(), wake: Notify::new(), hurry: AtomicBool::new(false), changed: Arc::new(AtomicBool::new(true)), watcher: Default::default(), quiet: engine::QUIET, second: Duration::from_secs(1) })
    }

    fn file(&self) -> PathBuf {
        self.host.data.join("sync.json")
    }

    fn folder_file(&self, mark: &str) -> PathBuf {
        self.host.data.join("sync").join(format!("{mark}.json"))
    }

    /// The time of the last run is only kept roughly, or the file would be written every few seconds for nothing.
    fn save(&self, store: &mut Store) -> Reply<()> {
        const ROUGHLY: u64 = 5 * 60 * 1000;
        let synced = store.saved.synced;
        store.saved.synced = synced.map(|t| t - t % ROUGHLY);
        let json = serde_json::to_vec(&store.saved);
        store.saved.synced = synced;
        let json = json.map_err(|e| e.to_string())?;
        if json != store.stored {
            std::fs::create_dir_all(&self.host.data).map_err(|e| files::explain(&e))?;
            files::write_atomic(&self.file(), &json)?;
            store.stored = json;
        }
        Ok(())
    }

    fn save_folder(&self, folder: &mut Folder) {
        if let Err(e) = folder.save(&self.folder_file(&folder.mark)) {
            eprintln!("The state of the sync could not be stored: {e}");
        }
    }

    /// Ends the current run and waits for its store.
    async fn take(&self) -> OwnedMutexGuard<Store> {
        self.stop.lock().unwrap().cancel();
        let store = self.store.clone().lock_owned().await;
        *self.stop.lock().unwrap() = CancellationToken::new();
        store
    }

    /// A run that was ended has to start again, whatever it was for.
    fn again(&self) {
        self.hurry.store(true, SeqCst);
        self.wake.notify_one();
    }

    fn account(&self, user: &User) -> String {
        format!("{} {}", self.server.as_ref().map(|s| s.origin().ascii_serialization()).unwrap_or_default(), user.id)
    }

    // ---- How it stands

    fn tell(&self, status: Status) -> Status {
        let mut shown = self.shown.lock().unwrap();
        if *shown != status {
            *shown = status.clone();
            (self.host.show)(&status);
        }
        status
    }

    fn status(&self) -> Status {
        self.shown.lock().unwrap().clone()
    }

    fn publish(&self, store: &Store) -> Status {
        // A sign-in that waits for the browser shows until it is over.
        let before = self.status();
        if before.state == "signing-in" && self.asking.lock().unwrap().is_some() {
            return before;
        }
        let account = store.saved.user.as_ref().and_then(|u| store.saved.accounts.get(&self.account(u)));
        let mut conflicts: Vec<Copy> = store.folders.values().filter_map(|f| Some((f.root.as_ref()?, &f.conflicts))).flat_map(|(root, all)| all.iter().map(|c| Copy { path: root.join(c.path.split('/').collect::<PathBuf>()), at: c.at })).collect();
        // One that was renamed or removed has been dealt with.
        conflicts.retain(|c| c.path.exists());
        conflicts.sort_by_key(|c| std::cmp::Reverse(c.at));
        let listed = |w: &Workspace| Listed { workspace: w.clone(), synced: account.is_some_and(|a| a.folders.get(&w.id).is_some_and(|c| c.on)), folder: store.folders.get(&w.id).and_then(|f| f.root.clone()) };
        self.tell(Status {
            // Not at rest while another run is asked for.
            state: if account.is_none() { "signed-out" } else { store.state.unwrap_or(if self.hurry.load(SeqCst) { "syncing" } else { "idle" }) },
            user: account.and(store.saved.user.clone()),
            code: None,
            link: None,
            error: store.error.clone(),
            last_synced: account.and(store.saved.synced),
            workspaces: account.map_or(vec![], |a| a.workspaces.iter().map(listed).collect()),
            conflicts: if account.is_some() { conflicts } else { vec![] },
        })
    }

    fn busy(&self) {
        let status = self.status();
        if status.state != "syncing" && status.user.is_some() {
            self.tell(Status { state: "syncing", error: None, ..status });
        }
    }

    // ---- The account

    /// Reads what was kept. The keychain is only asked when somebody was signed in.
    async fn begin(&self) {
        let mut store = self.take().await;
        store.saved = std::fs::read(self.file()).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        let (Some(user), Ok(server)) = (store.saved.user.clone(), &self.server) else { return };
        match self.place.load() {
            Ok(Some(session)) if session.user == user.id && session.server == server.origin().ascii_serialization() => {
                store.token = Some(session.token);
                self.open_folders(&mut store);
            }
            Ok(_) => {
                store.saved.user = None;
                store.error = Some("You are signed out. Sign in again to go on syncing.".into());
            }
            Err(e) => {
                store.saved.user = None;
                store.error = Some(e);
            }
        }
        self.publish(&store);
    }

    fn open_folders(&self, store: &mut Store) {
        store.folders.clear();
        let Some(account) = store.saved.user.as_ref().and_then(|u| store.saved.accounts.get(&self.account(u))) else { return };
        let library = (self.host.library)().ok();
        for (id, chosen) in &account.folders {
            let mut folder = Folder::load(&self.folder_file(&chosen.mark), &chosen.mark);
            if let Some(library) = &library {
                folder.locate(library);
            }
            store.folders.insert(id.clone(), folder);
        }
    }

    /// The session is over. What is known about the folders stays, so signing in again goes on where this stopped.
    fn close_account(&self, store: &mut Store, why: Option<&str>) {
        self.place.clear();
        store.saved.user = None;
        (store.token, store.listed, store.state, store.error) = (None, None, None, why.map(Into::into));
        store.failures = 0;
        store.folders.clear();
        *self.watcher.lock().unwrap() = None;
        if let Err(e) = self.save(store) {
            eprintln!("The state of the sync could not be stored: {e}");
        }
    }

    async fn sign_in(self: &Arc<Self>) -> Reply<Status> {
        let server = self.server.clone()?;
        let status = self.status();
        if status.user.is_some() {
            return Ok(status);
        }
        let stop = CancellationToken::new();
        {
            let mut asking = self.asking.lock().unwrap();
            if asking.is_some() {
                // The page in the browser was closed, perhaps.
                status.link.iter().for_each(|l| (self.host.browse)(l));
                return Ok(status);
            }
            *asking = Some(stop.clone());
        }
        let asked = async { let http = client::http(&server)?; Ok::<_, String>((session::ask(&http, &server).await?, http)) }.await;
        let (asked, http) = match asked {
            Ok(asked) => asked,
            Err(e) => {
                *self.asking.lock().unwrap() = None;
                return Err(e);
            }
        };
        if stop.is_cancelled() {
            return Ok(self.status());
        }
        let status = self.tell(Status { state: "signing-in", code: Some(asked.code.clone()), link: Some(asked.link.clone()), error: None, ..status });
        (self.host.browse)(&asked.link);
        let core = self.clone();
        tauri::async_runtime::spawn(async move {
            let token = tokio::select! {
                _ = stop.cancelled() => return,
                token = session::wait(&http, &server, &asked, core.second) => token,
            };
            let done = match token {
                Ok(token) => core.enter(&server, token, &stop).await,
                Err(e) => Err(e),
            };
            if stop.is_cancelled() {
                return;
            }
            *core.asking.lock().unwrap() = None;
            let mut store = core.take().await;
            store.error = done.err();
            core.publish(&store);
            drop(store);
            core.again();
        });
        Ok(status)
    }

    /// Takes over a new session.
    async fn enter(&self, server: &Url, token: String, stop: &CancellationToken) -> Reply<()> {
        let cloud = Client::new(server, &token)?;
        let me = match cloud.me().await {
            Ok(me) => me,
            Err(_) => {
                let _ = cloud.sign_out().await;
                return Err("The cloud can’t be reached. Your sign-in was not finished, so try again.".into());
            }
        };
        let mut store = self.take().await;
        let session = Session { server: server.origin().ascii_serialization(), user: me.user.id.clone(), token: token.clone() };
        let kept = if stop.is_cancelled() { Err("The sign-in was cancelled.".into()) } else { self.place.save(&session) };
        if let Err(e) = kept {
            let _ = cloud.sign_out().await;
            return Err(e);
        }
        let key = self.account(&me.user);
        store.saved.user = Some(me.user);
        store.saved.synced = None;
        store.saved.accounts.entry(key).or_default().workspaces = me.workspaces;
        (store.token, store.listed, store.state, store.failures) = (Some(token), Some(Instant::now()), None, 0);
        self.open_folders(&mut store);
        self.save(&mut store)
    }

    async fn cancel(&self) -> Status {
        if let Some(stop) = self.asking.lock().unwrap().take() {
            stop.cancel();
        }
        let store = self.take().await;
        let status = self.publish(&store);
        drop(store);
        self.again();
        status
    }

    async fn sign_out(&self) -> Status {
        let mut store = self.take().await;
        let token = store.token.take();
        self.close_account(&mut store, None);
        let status = self.publish(&store);
        drop(store);
        // Out of reach, the session still ends by itself on the server.
        if let (Some(token), Ok(server)) = (token, &self.server) {
            if let Ok(cloud) = Client::new(server, &token) {
                let _ = cloud.sign_out().await;
            }
        }
        status
    }

    // ---- The folders

    async fn set_workspace(&self, id: &str, on: bool) -> Reply<Status> {
        let mut guard = self.take().await;
        let store = &mut *guard;
        let changed = self.choose(store, id, on);
        let status = self.publish(store);
        drop(guard);
        self.changed.store(true, SeqCst);
        self.again();
        changed.map(|()| status)
    }

    fn choose(&self, store: &mut Store, id: &str, on: bool) -> Reply<()> {
        let key = store.saved.user.as_ref().map(|u| self.account(u)).ok_or("Sign in first.")?;
        let account = store.saved.accounts.get_mut(&key).ok_or("Sign in first.")?;
        let name = account.workspaces.iter().find(|w| w.id == id).map(|w| w.name.clone()).ok_or("There is no such workspace.")?;
        if account.folders.get(id).is_some_and(|c| c.on) == on {
            return Ok(());
        }
        if on {
            let library = (self.host.library)()?;
            let known = store.folders.get_mut(id).and_then(|f| f.locate(&library).map(|_| f));
            let mark = match known {
                Some(folder) => {
                    folder.fresh = true;
                    folder.retry();
                    folder.mark.clone()
                }
                None => {
                    let mut bytes = [0; 16];
                    getrandom::fill(&mut bytes).map_err(|e| e.to_string())?;
                    let mark: String = bytes.iter().map(|b| format!("{b:02x}")).collect();
                    store.folders.insert(id.into(), Folder::make(&library, &name, &mark)?);
                    mark
                }
            };
            store.folders.get_mut(id).into_iter().for_each(|f| self.save_folder(f));
            account.folders.insert(id.into(), Chosen { mark, on });
        } else if let Some(chosen) = account.folders.get_mut(id) {
            chosen.on = false;
        }
        store.error = None;
        self.save(store)
    }

    /// Watches the synced folders. Returns false while that does not work, and then they are looked through each time.
    fn watch(self: &Arc<Self>, roots: Vec<PathBuf>) -> bool {
        let mut watcher = self.watcher.lock().unwrap();
        if watcher.as_ref().is_some_and(|(known, _)| *known == roots) {
            return true;
        }
        *watcher = None;
        self.changed.store(true, SeqCst);
        let (core, changed) = (Arc::downgrade(self), self.changed.clone());
        let made = new_debouncer(Duration::from_millis(500), move |batch: Result<DebouncedEventBatch, _>| {
            let quiet = matches!(&batch, Ok(DebouncedEventBatch::Events(events)) if events.iter().all(|e| workspace::is_noise(&files::file_name(&e.path))));
            if !quiet {
                changed.store(true, SeqCst);
                core.upgrade().inspect(|c| c.wake.notify_one());
            }
        });
        let made = made.and_then(|mut w| {
            roots.iter().try_for_each(|r| w.watcher().watch(r, RecursiveMode::Recursive))?;
            Ok(w)
        });
        match made {
            Ok(w) => {
                *watcher = Some((roots, w));
                true
            }
            Err(e) => {
                eprintln!("The synced folders could not be watched: {e}");
                false
            }
        }
    }

    // ---- Runs

    /// Goes over every chosen workspace once.
    async fn round(self: &Arc<Self>, store: &mut Store, fetch: bool) -> Ended {
        let stop = self.stop.lock().unwrap().clone();
        let (Some(user), Some(token), Ok(server)) = (store.saved.user.clone(), store.token.clone(), &self.server) else { return Ended::Done { wait: None } };
        let key = self.account(&user);
        let cloud = match Client::new(server, &token) {
            Ok(cloud) => cloud,
            Err(e) => {
                (store.state, store.error) = (Some("error"), Some(e));
                return Ended::Done { wait: None };
            }
        };
        let mut notes: Vec<String> = vec![];
        if fetch && store.listed.is_none_or(|t| t.elapsed() > LIST_AGE) {
            let me = tokio::select! { biased; _ = stop.cancelled() => return Ended::Stopped, me = cloud.me() => me };
            match me {
                Ok(me) if me.user.id == user.id => self.heard(store, &key, me, &mut notes),
                Ok(_) => return self.failed(store, Failure::SignedOut),
                Err(e) => return self.failed(store, e),
            }
        }
        let account = store.saved.accounts.entry(key).or_default();
        let on: Vec<Workspace> = account.workspaces.iter().filter(|w| account.folders.get(&w.id).is_some_and(|c| c.on)).cloned().collect();
        let library = match (self.host.library)() {
            Ok(library) => library,
            Err(e) => {
                (store.state, store.error) = if on.is_empty() { (None, None) } else { (Some("error"), Some(e)) };
                return Ended::Done { wait: None };
            }
        };
        let roots: Vec<PathBuf> = on.iter().filter_map(|w| store.folders.get_mut(&w.id)?.locate(&library)).collect();
        let watched = self.watch(roots);
        // Taken before anything is read, so a change in between counts for the next run.
        let look = self.changed.swap(false, SeqCst) || !watched;
        let (mut hint, mut wait) = (None, None);
        for workspace in &on {
            let Some(folder) = store.folders.get_mut(&workspace.id) else { continue };
            let busy = || self.busy();
            let job = Job { cloud: &cloud, workspace, library: &library, person: &user.name, trash: &self.host.trash, busy: &busy, quiet: self.quiet, fetch, look };
            // Dropping the run is safe, because it notes every step in the folder before it waits for anything.
            let result = tokio::select! { biased; _ = stop.cancelled() => None, result = engine::run(&job, folder) => Some(result) };
            let touched = folder.touched();
            self.save_folder(folder);
            if !touched.is_empty() {
                (self.host.touched)(touched.iter().map(|p| p.to_string_lossy().into_owned()).collect());
            }
            match result {
                None => {
                    self.changed.store(true, SeqCst);
                    return Ended::Stopped;
                }
                Some(Ok(Outcome { notes: more, hint: told, wait: again })) => {
                    notes.extend(more);
                    hint = hint.or(told);
                    wait = wait.or(again);
                }
                Some(Err(Stop::Here(why))) => notes.insert(0, why),
                Some(Err(Stop::Cloud(e))) => {
                    self.changed.store(true, SeqCst);
                    match e {
                        // Only this workspace. The list tells what is left of it.
                        Failure::Refused { code, message, .. } if code == "forbidden" || code == "not-found" => {
                            store.listed = None;
                            notes.push(format!("“{}” can’t be synced. {message}", workspace.name));
                        }
                        e => return self.failed(store, e),
                    }
                }
            }
        }
        if wait.is_some() {
            self.changed.store(true, SeqCst);
        }
        if fetch {
            store.failures = 0;
            if !on.is_empty() && wait.is_none() {
                store.saved.synced = Some(now());
            }
        }
        // A file that is still changing is about to be sent.
        store.state = if notes.is_empty() { wait.map(|_| "syncing") } else { Some("error") };
        store.error = summary(notes).or(hint);
        if let Err(e) = self.save(store) {
            (store.state, store.error) = (Some("error"), Some(format!("The state of the sync could not be stored. {e}")));
        }
        Ended::Done { wait }
    }

    fn heard(&self, store: &mut Store, key: &str, me: Me, notes: &mut Vec<String>) {
        let account = store.saved.accounts.entry(key.into()).or_default();
        for (id, chosen) in &mut account.folders {
            if chosen.on && !me.workspaces.iter().any(|w| w.id == *id) {
                // Said now and not again, because nothing can be done about it here.
                let name = account.workspaces.iter().find(|w| w.id == *id).map_or("a workspace", |w| &w.name);
                notes.push(format!("“{name}” is not synced any more. You no longer have access to it, and its folder stays on this computer."));
                chosen.on = false;
            }
        }
        account.workspaces = me.workspaces;
        store.saved.user = Some(me.user);
        store.listed = Some(Instant::now());
    }

    fn failed(&self, store: &mut Store, e: Failure) -> Ended {
        store.failures += 1;
        match e {
            Failure::SignedOut => self.close_account(store, Some("Your sign-in has ended. Sign in again to go on syncing. Your files are still here.")),
            Failure::Offline => (store.state, store.error) = (Some("offline"), None),
            Failure::Refused { message, .. } => (store.state, store.error) = (Some("error"), Some(format!("The cloud can’t sync right now. {message}"))),
        }
        Ended::Done { wait: None }
    }

    /// How long after the last time the cloud is asked again.
    fn pause(&self, failures: u32) -> Duration {
        let usual = if (self.host.visible)() { POLL.0 } else { POLL.1 };
        if failures == 0 { usual } else { usual.max(POLL.0 * 2u32.pow(failures.min(5))).min(LONGEST_PAUSE) }
    }

    /// Runs for as long as the app does.
    async fn live(self: Arc<Self>) {
        self.begin().await;
        let mut asked: Option<Instant> = None;
        let mut local: Option<Instant> = None;
        let mut failures = 0;
        loop {
            let signed_in = self.status().user.is_some();
            let poll = asked.map_or_else(Instant::now, |t| t + self.pause(failures));
            // While the server is out of reach, changes of files wait for it as well.
            let next = if failures > 0 { poll } else { local.map_or(poll, |l| l.min(poll)) };
            if signed_in {
                tokio::select! { _ = self.wake.notified() => {}, _ = tokio::time::sleep_until(next.into()) => {} }
            } else {
                self.wake.notified().await;
            }
            let hurry = self.hurry.swap(false, SeqCst);
            if self.changed.load(SeqCst) && local.is_none() {
                local = Some(Instant::now() + self.quiet);
            }
            let fetch = hurry || asked.is_none_or(|t| t.elapsed() >= self.pause(failures));
            if !fetch && (failures > 0 || local.is_none_or(|l| l > Instant::now())) {
                continue;
            }
            let mut store = self.store.clone().lock_owned().await;
            let ended = self.round(&mut store, fetch).await;
            local = None;
            match ended {
                // Whoever ended it wakes this loop again.
                Ended::Stopped => continue,
                Ended::Done { wait } => local = wait.map(|w| Instant::now() + w),
            }
            failures = store.failures;
            if fetch || failures > 0 {
                asked = Some(Instant::now());
            }
            self.publish(&store);
        }
    }
}

/// The page takes the first sentence as the title.
fn summary(mut notes: Vec<String>) -> Option<String> {
    let mut known = std::collections::HashSet::new();
    notes.retain(|n| known.insert(n.clone()));
    let more = notes.len().saturating_sub(3);
    notes.truncate(3);
    if more > 0 {
        notes.push(format!("{more} more could not be synced."));
    }
    (!notes.is_empty()).then(|| notes.join("\n"))
}

/// Starts with the app. Without an account it only waits.
pub fn start(app: &AppHandle) {
    let Ok(data) = data_dir(app) else { return };
    let (shown, touched, browser, window, books) = (app.clone(), app.clone(), app.clone(), app.clone(), app.clone());
    let host = Host {
        library: Box::new(move || library::place(&books).map(|(path, _)| files::resolve(&path))),
        trash: Box::new(trash(&data)),
        show: Box::new(move |status| drop(shown.emit_to("main", "sync-status", status))),
        touched: Box::new(move |dirs| drop(touched.emit_to("main", "workspace-change", dirs))),
        browse: Box::new(move |link| {
            // Tests answer in place of the browser.
            if !crate::hidden_for_tests() {
                let _ = browser.opener().open_url(link, None::<&str>);
            }
        }),
        visible: Box::new(move || window.get_webview_window("main").is_some_and(|w| w.is_visible().unwrap_or(false) && !w.is_minimized().unwrap_or(false))),
        data: data.clone(),
    };
    let core = Core::new(host, client::server(), place(app, &data));
    app.manage(Syncing(core.clone()));
    tauri::async_runtime::spawn(core.live());
}

fn place(app: &AppHandle, data: &Path) -> Place {
    #[cfg(debug_assertions)]
    if std::env::var_os("OPENPLEAT_DATA_DIR").is_some() {
        return Place::File(data.join("session"));
    }
    Place::Keychain { service: app.config().identifier.clone(), file: data.join("session") }
}

/// Tests have a trash of their own.
fn trash(data: &Path) -> impl Fn(&Path) -> Reply<()> + Send + Sync + 'static {
    let own = data.join("Trash");
    move |path| {
        if crate::hidden_for_tests() {
            let to = own.join(format!("{} {}", now(), files::file_name(path)));
            return std::fs::create_dir_all(&own).and_then(|()| std::fs::rename(path, to)).map_err(|e| files::explain(&e));
        }
        workspace::to_trash(path)
    }
}

/// The window came to the front, where the person expects the latest.
pub fn wake(app: &AppHandle) {
    if let Some(sync) = app.try_state::<Syncing>() {
        sync.0.wake.notify_one();
    }
}

/// Sync stands still until this is dropped. While the library moves, a folder that is half there must not be compared.
pub struct Still {
    store: Option<OwnedMutexGuard<Store>>,
    core: Arc<Core>,
}

impl Drop for Still {
    fn drop(&mut self) {
        self.store = None;
        self.core.changed.store(true, SeqCst);
        self.core.again();
    }
}

pub async fn hold(app: &AppHandle) -> Option<Still> {
    let core = app.try_state::<Syncing>()?.0.clone();
    Some(Still { store: Some(core.take().await), core })
}

/// Whether this build knows a cloud. Without one the page shows nothing of sync.
#[tauri::command]
pub fn sync_offered() -> bool {
    client::server().is_ok()
}

#[tauri::command]
pub async fn sync_status(sync: State<'_, Syncing>) -> Reply<Status> {
    Ok(sync.0.status())
}

#[tauri::command]
pub async fn sync_sign_in(sync: State<'_, Syncing>) -> Reply<Status> {
    sync.0.sign_in().await
}

#[tauri::command]
pub async fn sync_cancel(sync: State<'_, Syncing>) -> Reply<Status> {
    Ok(sync.0.cancel().await)
}

#[tauri::command]
pub async fn sync_sign_out(sync: State<'_, Syncing>) -> Reply<Status> {
    Ok(sync.0.sign_out().await)
}

#[tauri::command]
pub async fn sync_set_workspace(sync: State<'_, Syncing>, id: String, on: bool) -> Reply<Status> {
    sync.0.set_workspace(&id, on).await
}

/// Starts a run and returns at once. The status tells how it goes on.
#[tauri::command]
pub async fn sync_now(sync: State<'_, Syncing>) -> Reply<Status> {
    Ok(sync.0.now().await)
}

impl Core {
    async fn now(&self) -> Status {
        if self.status().user.is_none() {
            return self.status();
        }
        // Not when a run is on already: it would only start from the beginning.
        if let Ok(mut store) = self.store.try_lock() {
            store.folders.values_mut().for_each(Folder::retry);
            store.listed = None;
        }
        self.changed.store(true, SeqCst);
        self.busy();
        self.again();
        self.status()
    }
}

#[cfg(test)]
mod tests;
