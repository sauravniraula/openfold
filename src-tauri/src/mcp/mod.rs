//! Lets AI agents use the running app through the Model Context Protocol. The page owns the tools
//! (`lib/commands.ts`); this side owns the server, the sign-in and the files agents may name.

mod client_id;
mod config;
mod http;
mod hub;
mod oauth;

use crate::{background, files, AppState};
use http::Server;
use hub::{Hub, ToolSpec};
use oauth::{now, Approval, Auth, Connected};
use percent_encoding::percent_decode_str;
use serde::Serialize;
use serde_json::Value;
use std::net::TcpListener;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use tauri::ipc::{InvokeBody, Request};
use tauri::plugin::TauriPlugin;
use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Emitter, Manager, RunEvent, State, WindowEvent, Wry};

type Reply<T> = Result<T, String>;

/// The product name. Everything in this module that names the app uses it.
pub const APP: &str = "Openpleat";

pub struct Mcp {
    hub: Arc<Hub>,
    auth: Arc<Auth>,
    running: tokio::sync::Mutex<Option<Server>>,
    error: std::sync::Mutex<Option<String>>,
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    enabled: bool,
    always_on: bool,
    url: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<String>,
    clients: Vec<Connected>,
}

fn show(app: &AppHandle) -> Reply<()> {
    app.get_webview_window("main").ok_or_else(|| format!("{APP} has no open window. Open it and try again."))?;
    background::show(app);
    Ok(())
}

fn status(app: &AppHandle) -> Status {
    let mcp = app.state::<Mcp>();
    let error = mcp.error.lock().unwrap().clone();
    Status {
        enabled: mcp.auth.enabled(),
        always_on: background::always_on(app),
        url: mcp.auth.resource(),
        error,
        clients: mcp.auth.connected(now()),
    }
}

impl Mcp {
    fn new(app: &AppHandle) -> Reply<Mcp> {
        let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
        let (page, asking, listening) = (app.clone(), app.clone(), app.clone());
        let hub = Hub::new(Box::new(move |call| {
            let window = page.get_webview_window("main").ok_or_else(|| format!("The {APP} window is closed. Open it and try again."))?;
            window.emit_to("main", "mcp-call", call).map_err(|e| e.to_string())
        }));
        let ask = move |approval: Approval| {
            show(&asking)?;
            asking.emit_to("main", "mcp-approval", approval).map_err(|e| e.to_string())
        };
        let auth = Auth::new(dir, ask, move || drop(listening.emit_to("main", "mcp-status", status(&listening))));
        Ok(Mcp { hub: Arc::new(hub), auth: Arc::new(auth), running: Default::default(), error: Default::default() })
    }

    /// Makes the server match the settings. `listener` is a port that was already claimed for it.
    async fn apply(&self, listener: Option<TcpListener>) {
        let mut running = self.running.lock().await;
        if let Some(server) = running.take() {
            server.stop().await;
        }
        let started = self.auth.enabled().then(|| self.start(listener)).transpose();
        *self.error.lock().unwrap() = started.as_ref().err().cloned();
        *running = started.ok().flatten();
    }

    fn start(&self, listener: Option<TcpListener>) -> Reply<Server> {
        let listener = listener.map_or_else(|| http::bind(self.auth.port()), Ok)?;
        Ok(Server::start(listener, self.hub.clone(), self.auth.clone()))
    }

    async fn is_running(&self) -> bool {
        self.running.lock().await.is_some()
    }
}

/// Starts the server with the app, also when the app starts hidden, and follows the page.
pub fn init() -> TauriPlugin<Wry> {
    tauri::plugin::Builder::new("mcp")
        .setup(|app, _| {
            app.manage(Mcp::new(app)?);
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                let mcp = app.state::<Mcp>();
                // Another program may let go of the port, for example an older this app that is closing.
                while mcp.auth.enabled() && !mcp.is_running().await {
                    let before = mcp.error.lock().unwrap().clone();
                    mcp.apply(None).await;
                    if *mcp.error.lock().unwrap() != before {
                        let _ = app.emit_to("main", "mcp-status", status(&app));
                    }
                    tokio::time::sleep(Duration::from_secs(5)).await;
                }
            });
            Ok(())
        })
        .on_page_load(|webview, load| {
            if webview.label() == "main" && load.event() == PageLoadEvent::Started {
                webview.state::<Mcp>().hub.page_gone();
            }
        })
        .on_event(|app, event| {
            if matches!(event, RunEvent::WindowEvent { label, event: WindowEvent::Destroyed, .. } if label == "main") {
                app.state::<Mcp>().hub.page_gone();
            }
        })
        .build()
}

#[tauri::command]
pub fn mcp_register(mcp: State<Mcp>, tools: Vec<ToolSpec>) {
    mcp.hub.register(tools);
}

#[tauri::command]
pub fn mcp_reply(mcp: State<Mcp>, id: u64, result: Option<Value>, error: Option<String>) {
    mcp.hub.reply(id, error.map_or(Ok(result.unwrap_or_default()), Err));
}

#[tauri::command(async)]
pub fn mcp_status(app: AppHandle) -> Status {
    status(&app)
}

#[tauri::command]
pub async fn mcp_set_enabled(app: AppHandle, on: bool) -> Reply<Status> {
    let mcp = app.state::<Mcp>();
    mcp.auth.set_enabled(on)?;
    if !on || !mcp.is_running().await {
        mcp.apply(None).await;
    }
    changed(&app)
}

#[tauri::command]
pub async fn mcp_set_always_on(app: AppHandle, on: bool) -> Reply<Status> {
    background::set_always_on(&app, on)?;
    changed(&app)
}

/// Keeps the working server when the new port cannot be used.
#[tauri::command]
pub async fn mcp_set_port(app: AppHandle, port: u16) -> Reply<Status> {
    let mcp = app.state::<Mcp>();
    if port < 1024 {
        return Err("Choose a port between 1024 and 65535.".into());
    }
    if port != mcp.auth.port() || !mcp.is_running().await {
        let listener = http::bind(port)?;
        mcp.auth.set_port(port)?;
        mcp.apply(Some(listener)).await;
    }
    changed(&app)
}

#[tauri::command(async)]
pub fn mcp_disconnect(app: AppHandle, id: String) -> Reply<Status> {
    app.state::<Mcp>().auth.disconnect(&id)?;
    Ok(status(&app))
}

/// Sign-ins that still wait for an answer, for a page that loads after they arrived.
#[tauri::command]
pub fn mcp_approvals(mcp: State<Mcp>) -> Vec<Approval> {
    mcp.auth.approvals(now())
}

#[tauri::command]
pub fn mcp_approval_reply(mcp: State<Mcp>, id: u64, allow: bool) -> Reply<()> {
    mcp.auth.decide(id, allow, now())
}

fn changed(app: &AppHandle) -> Reply<Status> {
    let status = status(app);
    let _ = app.emit_to("main", "mcp-status", status.clone());
    Ok(status)
}

impl Mcp {
    /// Whether an agent waits for an answer.
    pub fn busy(&self) -> bool {
        self.hub.busy()
    }
}

/// The commands below take any path, so they only work while an agent waits for an answer.
pub fn agent_path(mcp: &Mcp, path: &str) -> Reply<PathBuf> {
    if !mcp.hub.busy() {
        return Err("Only a connected agent can name a path.".into());
    }
    let path = PathBuf::from(path);
    path.is_absolute().then_some(path).ok_or("Give the full path, starting at the root of the disk.".into())
}

#[tauri::command(async)]
pub fn mcp_open_path(mcp: State<Mcp>, state: State<AppState>, path: String) -> Reply<files::OpenedFile> {
    let path = agent_path(&mcp, &path)?;
    let doc = open_document(&path)?;
    state.approve(Path::new(&doc.path));
    Ok(doc)
}

/// Images for a board. Anything else on the disk stays out of reach.
#[tauri::command(async)]
pub fn mcp_read_file(mcp: State<Mcp>, path: String) -> Reply<tauri::ipc::Response> {
    read_image(&agent_path(&mcp, &path)?).map(tauri::ipc::Response::new)
}

/// Adds a font file and returns the names of its families.
#[tauri::command(async)]
pub fn mcp_add_font(app: AppHandle, mcp: State<Mcp>, path: String) -> Reply<Vec<String>> {
    crate::typefaces::add_path(&app, agent_path(&mcp, &path)?)
}

fn read_image(path: &Path) -> Reply<Vec<u8>> {
    // A link is judged by the file it leads to.
    let real = std::fs::canonicalize(path).map_err(|e| describe(path, &e))?;
    let extension = real.extension().and_then(|e| e.to_str()).unwrap_or_default().to_lowercase();
    if !["png", "jpg", "jpeg", "gif", "webp", "svg", "avif", "bmp"].contains(&extension.as_str()) {
        return Err("The images that can be read are .png, .jpg, .jpeg, .gif, .webp, .svg, .avif and .bmp files.".into());
    }
    files::read_limited(&real)
}

#[derive(serde::Serialize)]
pub struct Written {
    path: String,
    name: String,
    /// Tells the document's next save that this content was its own.
    version: String,
}

/// The content is the raw request body; the path and the choice to overwrite are headers.
#[tauri::command(async)]
pub fn mcp_write_path(mcp: State<Mcp>, state: State<AppState>, request: Request) -> Reply<Written> {
    let header = |k: &str| request.headers().get(k).and_then(|v| v.to_str().ok()).ok_or("Missing file details");
    let path = percent_decode_str(header("x-path")?).decode_utf8().map_err(|e| e.to_string())?;
    let path = agent_path(&mcp, &path)?;
    let InvokeBody::Raw(data) = request.body() else { return Err("Missing file content".into()) };
    write_file(&path, data, header("x-overwrite")? == "true")?;
    let path = files::resolve(&path);
    if files::kind_of(&path).is_some() {
        state.approve(&path);
    }
    Ok(Written { path: path.to_string_lossy().into_owned(), name: files::file_name(&path), version: files::version_of(data) })
}

/// A link must lead to a document too, so `note.md` cannot expose a private file of another type.
fn open_document(path: &Path) -> Reply<files::OpenedFile> {
    files::kind_of(path).ok_or("The types that can be opened are .board, .md, .markdown, .html and .htm files.")?;
    let real = std::fs::canonicalize(path).map_err(|e| describe(path, &e))?;
    if !real.is_file() {
        return Err(format!("{} is not a file.", path.display()));
    }
    files::read_document(&real)
}

fn writable(path: &Path) -> bool {
    let extension = path.extension().and_then(|e| e.to_str()).unwrap_or_default().to_lowercase();
    files::kind_of(path).is_some() || ["pdf", "png", "svg"].contains(&extension.as_str())
}

fn write_file(path: &Path, data: &[u8], overwrite: bool) -> Reply<()> {
    const TYPES: &str = "The types that can be written are .board, .md, .markdown, .html, .htm, .pdf, .png and .svg files.";
    if !writable(path) {
        return Err(TYPES.into());
    }
    // Creating the file first claims the name, so nothing that appears meanwhile is overwritten.
    match std::fs::OpenOptions::new().write(true).create_new(true).open(path) {
        Ok(_) => files::write_atomic(path, data).inspect_err(|_| drop(std::fs::remove_file(path))),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists && overwrite => {
            let real = std::fs::canonicalize(path).map_err(|e| describe(path, &e))?;
            match real.is_file() && writable(&real) {
                true => files::write_atomic(&real, data),
                false => Err(format!("{} leads to another type of file. {TYPES}", path.display())),
            }
        }
        Err(e) => Err(describe(path, &e)),
    }
}

fn describe(path: &Path, e: &std::io::Error) -> String {
    let path = path.display();
    match e.kind() {
        std::io::ErrorKind::AlreadyExists => format!("{path} already exists. Ask to overwrite it or choose another name."),
        std::io::ErrorKind::NotFound => format!("{path} or its folder does not exist."),
        std::io::ErrorKind::PermissionDenied => format!("There is no permission to use {path}."),
        _ => format!("Could not use {path}: {e}"),
    }
}

#[cfg(test)]
mod tests;
