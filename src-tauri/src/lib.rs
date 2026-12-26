mod background;
#[cfg(debug_assertions)]
mod debug;
mod export;
mod files;
mod html_render;
mod library;
mod mcp;
mod preview;
mod recent;
mod renamed;
mod sync;
mod typefaces;
mod workspace;

use files::OpenedFile;
use percent_encoding::percent_decode_str;
use preview::Previews;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering::SeqCst};
use std::sync::Mutex;
use std::time::Duration;
use tauri::ipc::{Invoke, InvokeBody, Request, Response};
#[cfg(target_os = "macos")]
use tauri::menu::AboutMetadata;
use tauri::menu::{CheckMenuItem, CheckMenuItemBuilder, Menu, MenuBuilder, MenuItemBuilder, SubmenuBuilder};
use tauri::{AppHandle, DragDropEvent, Emitter, Manager, State, Theme, WebviewWindow, WindowEvent, Wry};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult};
use tauri_plugin_opener::OpenerExt;

#[derive(Default)]
struct AppState {
    /// Paths the user picked, so the page can never write to or serve arbitrary locations.
    approved: Mutex<HashSet<PathBuf>>,
    page: Mutex<Page>,
    dirty: AtomicBool,
    fullscreen: AtomicBool,
    /// Open dialogs. Menu commands and closing wait until the question on screen is answered.
    dialogs: AtomicUsize,
}

#[derive(Default)]
struct Page {
    ready: bool,
    /// Files the system asked for before the page could show them.
    waiting: Vec<PathBuf>,
}

impl AppState {
    fn approve(&self, path: &Path) {
        self.approved.lock().unwrap().insert(path.to_path_buf());
    }
    fn allowed(&self, path: Option<String>) -> Option<PathBuf> {
        path.map(PathBuf::from).filter(|p| self.approved.lock().unwrap().contains(p))
    }
    fn is_ready(&self) -> bool {
        self.page.lock().unwrap().ready
    }
}

type Reply<T> = Result<T, String>;

/// The View menu entries, so their check marks can follow the choice.
struct ThemeItems(Vec<(&'static str, CheckMenuItem<Wry>)>);
/// The entry in the File menu that shows whether auto save is on.
struct AutoSaveItem(CheckMenuItem<Wry>);

/// Where the app keeps its own settings. Debug builds can point it elsewhere for tests.
fn data_dir(app: &AppHandle) -> Reply<PathBuf> {
    #[cfg(debug_assertions)]
    if let Some(dir) = std::env::var_os("OPENPLEAT_DATA_DIR") {
        return Ok(dir.into());
    }
    app.path().app_data_dir().map_err(|e| e.to_string())
}

/// Debug builds started with OPENPLEAT_HIDDEN=1 stay off the user's screen and never take the focus.
fn hidden_for_tests() -> bool {
    cfg!(debug_assertions) && std::env::var_os("OPENPLEAT_HIDDEN").is_some()
}

struct DialogGuard(AppHandle);

impl DialogGuard {
    /// Counts the dialog as open until dropped, and makes sure the window it belongs to can be seen.
    fn new(app: &AppHandle) -> Self {
        app.state::<AppState>().dialogs.fetch_add(1, SeqCst);
        if app.get_webview_window("main").is_some_and(|w| !w.is_visible().unwrap_or(true)) {
            background::show(app);
        }
        Self(app.clone())
    }
}

impl Drop for DialogGuard {
    fn drop(&mut self) {
        self.0.state::<AppState>().dialogs.fetch_sub(1, SeqCst);
    }
}

/// Asks a question and returns the label that was chosen. The last one, Cancel, is also given by Escape.
/// Must not run on the main thread, which has to keep drawing the dialog.
fn ask<'a>(app: &AppHandle, title: String, text: &str, yes: &'a str, no: Option<&'a str>) -> &'a str {
    let _open = DialogGuard::new(app);
    let buttons = match no {
        Some(no) => MessageDialogButtons::YesNoCancelCustom(yes.into(), no.into(), "Cancel".into()),
        None => MessageDialogButtons::OkCancelCustom(yes.into(), "Cancel".into()),
    };
    let mut dialog = app.dialog().message(text).title(title).kind(MessageDialogKind::Warning).buttons(buttons);
    if let Some(window) = app.get_webview_window("main") {
        dialog = dialog.parent(&window);
    }
    match dialog.blocking_show_with_result() {
        MessageDialogResult::Yes | MessageDialogResult::Ok => yes,
        MessageDialogResult::No => no.unwrap_or("Cancel"),
        MessageDialogResult::Custom(s) if s == yes => yes,
        MessageDialogResult::Custom(s) if Some(s.as_str()) == no => no.unwrap_or("Cancel"),
        _ => "Cancel",
    }
}

/// Reads documents, and reports the ones that could not be read in a single message without holding up the rest.
fn load(app: &AppHandle, paths: Vec<PathBuf>) -> Vec<OpenedFile> {
    let (mut docs, mut errors) = (vec![], vec![]);
    for path in paths {
        let path = files::resolve(&path);
        match files::read_document(&path) {
            Ok(doc) => {
                app.state::<AppState>().approve(&path);
                docs.push(doc);
            }
            Err(e) => errors.push((files::file_name(&path), e)),
        }
    }
    let (title, text) = match errors.as_slice() {
        [] => return docs,
        [(name, e)] => (format!("“{name}” could not be opened"), e.clone()),
        all => (format!("{} files could not be opened", all.len()), all.iter().map(|(name, e)| format!("{name}: {e}")).collect::<Vec<_>>().join("\n")),
    };
    let app = app.clone();
    std::thread::spawn(move || {
        let _open = DialogGuard::new(&app);
        let mut dialog = app.dialog().message(text).title(title).kind(MessageDialogKind::Error);
        if let Some(window) = app.get_webview_window("main") {
            dialog = dialog.parent(&window);
        }
        dialog.blocking_show();
    });
    docs
}

/// Opens files the system hands over: from Finder, the command line or a second start.
fn open_paths(app: &AppHandle, paths: Vec<PathBuf>) {
    {
        let state = app.state::<AppState>();
        let mut page = state.page.lock().unwrap();
        if !page.ready {
            page.waiting.extend(paths);
            return;
        }
    }
    let app = app.clone();
    // A slow disk must not freeze the window.
    tauri::async_runtime::spawn_blocking(move || {
        for doc in load(&app, paths) {
            let _ = app.emit_to("main", "open-file", doc);
        }
    });
}

#[tauri::command]
async fn ready(app: AppHandle, state: State<'_, AppState>) -> Reply<Vec<OpenedFile>> {
    // A page that starts over has no documents, whatever the previous one said.
    state.dirty.store(false, SeqCst);
    let waiting = {
        let mut page = state.page.lock().unwrap();
        page.ready = true;
        std::mem::take(&mut page.waiting)
    };
    Ok(load(&app, waiting))
}

#[tauri::command]
async fn open_dialog(app: AppHandle, window: WebviewWindow) -> Vec<OpenedFile> {
    let picked: Vec<PathBuf> = {
        let _open = DialogGuard::new(&app);
        let picked = app.dialog().file().set_parent(&window).add_filter("Documents", &["board", "md", "markdown", "html", "htm"]).blocking_pick_files();
        picked.unwrap_or_default().into_iter().filter_map(|p| p.into_path().ok()).collect()
    };
    #[cfg(debug_assertions)]
    let picked = debug::chosen(picked);
    load(&app, picked)
}

/// Opens a file that was dropped on the window. Dropped paths are approved in `run`.
#[tauri::command]
async fn open_dropped(app: AppHandle, state: State<'_, AppState>, path: String) -> Reply<Option<OpenedFile>> {
    let path = state.allowed(Some(path)).ok_or("Not allowed")?;
    Ok(load(&app, vec![path]).pop())
}

#[tauri::command]
async fn read_dropped(state: State<'_, AppState>, path: String) -> Reply<Response> {
    let path = state.allowed(Some(path)).ok_or("Not allowed")?;
    files::read_limited(&path).map(Response::new)
}

/// Shows a save dialog and returns the chosen path, always with one of `exts`.
fn pick_save_path(app: &AppHandle, name: &str, label: &str, exts: &[&str]) -> Option<PathBuf> {
    let fits = |p: &Path| p.extension().and_then(|e| e.to_str()).is_some_and(|e| exts.contains(&e.to_lowercase().as_str()));
    let with_ext = |p: PathBuf| if fits(&p) { p } else { PathBuf::from(format!("{}.{}", p.to_string_lossy(), exts[0])) };
    let name = with_ext(name.into()).to_string_lossy().into_owned();
    let picked = {
        let _open = DialogGuard::new(app);
        let mut dialog = app.dialog().file().set_file_name(name).add_filter(label, exts);
        if let Some(window) = app.get_webview_window("main") {
            dialog = dialog.set_parent(&window);
        }
        dialog.blocking_save_file().and_then(|p| p.into_path().ok())
    };
    #[cfg(debug_assertions)]
    let picked = debug::chosen(picked.into_iter().collect()).pop();
    let picked = picked?;
    let path = with_ext(picked.clone());
    // The dialog only asked about replacing the name as typed.
    if path != picked && path.exists() {
        let title = format!("“{}” already exists. Replace it?", files::file_name(&path));
        if ask(app, title, "Replacing it overwrites what it contains now.", "Replace", None) != "Replace" {
            return None;
        }
    }
    Some(files::resolve(&path))
}

#[derive(serde::Serialize)]
struct Saved {
    path: String,
    name: String,
    version: String,
}

/// `version` is what the document was opened from; `taken` are the files open in other tabs.
/// A document without a file goes into the library. `choose` asks for a place instead.
/// `quiet` never asks anything, and fails where a person would have to answer.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
async fn save(app: AppHandle, state: State<'_, AppState>, path: Option<String>, name: String, kind: String, content: String, version: Option<String>, taken: Option<Vec<String>>, choose: bool, quiet: Option<bool>) -> Reply<Option<Saved>> {
    let new = path.is_none() && !choose;
    let mut target = state.allowed(path);
    if quiet == Some(true) {
        let Some(path) = &target else { return Err("Save it yourself to choose a place.".into()) };
        if let Some(why) = files::refuse_quietly(path, version.as_deref().unwrap_or_default(), content.as_bytes()) {
            return Err(why);
        }
    }
    if let (Some(path), Some(version)) = (&target, &version) {
        if files::changed_since(path, version, content.as_bytes()) {
            let title = format!("“{}” was changed by another app", files::file_name(path));
            match ask(&app, title, "Saving here would overwrite those changes. Save your version under another name to keep both.", "Save As…", Some("Overwrite")) {
                "Overwrite" => {}
                "Save As…" => target = None,
                _ => return Ok(None),
            }
        }
    }
    if new {
        if let Some(path) = workspace::keep(&app, &name, &kind, content.as_bytes()) {
            state.approve(&path);
            return Ok(Some(Saved { name: files::file_name(&path), path: path.to_string_lossy().into_owned(), version: files::version_of(content.as_bytes()) }));
        }
    }
    let target = match target {
        Some(path) => path,
        None => {
            let label = match kind.as_str() { "markdown" => "Markdown", "html" => "HTML", _ => "Board" };
            let Some(path) = pick_save_path(&app, &name, label, files::extensions(&kind)) else { return Ok(None) };
            if taken.unwrap_or_default().iter().any(|t| Path::new(t) == path) {
                return Err(format!("“{}” is open in another tab. Choose another name, or close that tab first.", files::file_name(&path)));
            }
            path
        }
    };
    files::write_atomic(&target, content.as_bytes())?;
    state.approve(&target);
    Ok(Some(Saved { name: files::file_name(&target), path: target.to_string_lossy().into_owned(), version: files::version_of(content.as_bytes()) }))
}

#[tauri::command]
fn set_preview(state: State<AppState>, previews: State<Previews>, id: String, html: String, base_path: Option<String>) -> Reply<String> {
    previews.set(&id, html, state.allowed(base_path).as_deref())
}

#[tauri::command]
fn drop_preview(previews: State<Previews>, id: String) {
    previews.remove(&id);
}

#[tauri::command]
async fn svg_to_png(svg: String, scale: f32) -> Reply<Response> {
    export::to_png(&svg, scale).map(Response::new)
}

#[tauri::command]
async fn svg_to_pdf(svg: String) -> Reply<Response> {
    export::to_pdf(&svg).map(Response::new)
}

/// Bytes arrive as the raw request body; the suggested name and format are headers.
/// `breaks` are the offsets where a page may end.
#[tauri::command]
async fn svg_to_pdf_pages(svg: String, breaks: Vec<f32>) -> Reply<Response> {
    export::to_pdf_pages(&svg, &breaks).map(Response::new)
}

#[tauri::command]
async fn render_png(app: AppHandle, state: State<'_, AppState>, html: String, width: f64, height: Option<f64>, scale: f64, base_path: Option<String>) -> Reply<Response> {
    let page = html_render::Page { html, file: state.allowed(base_path), width, height };
    html_render::png(&app, page, scale).await.map(Response::new)
}

#[tauri::command]
async fn render_pdf(app: AppHandle, state: State<'_, AppState>, html: String, width: f64, height: Option<f64>, paged: bool, base_path: Option<String>) -> Reply<Response> {
    let page = html_render::Page { html, file: state.allowed(base_path), width, height };
    html_render::pdf(&app, page, paged).await.map(Response::new)
}

#[tauri::command]
fn show_window(app: AppHandle) {
    background::show(&app);
}

#[tauri::command]
async fn save_export(app: AppHandle, request: Request<'_>) -> Reply<Option<String>> {
    let header = |k: &str| -> Reply<String> {
        let value = request.headers().get(k).and_then(|v| v.to_str().ok()).ok_or("Missing export details")?;
        percent_decode_str(value).decode_utf8().map(|s| s.into_owned()).map_err(|e| e.to_string())
    };
    let (name, format) = (header("x-name")?, header("x-format")?);
    let InvokeBody::Raw(data) = request.body() else { return Err("Missing export data".into()) };
    if !["pdf", "png", "svg", "html"].contains(&format.as_str()) {
        return Err("Unknown export format".into());
    }
    let Some(path) = pick_save_path(&app, &format!("{name}.{format}"), &format.to_uppercase(), &[&format]) else { return Ok(None) };
    files::write_atomic(&path, data)?;
    Ok(Some(path.to_string_lossy().into_owned()))
}

#[tauri::command]
async fn confirm_close(app: AppHandle, name: String) -> &'static str {
    match ask(&app, format!("Save changes to “{name}”?"), "Your changes will be lost if you don’t save them.", "Save", Some("Don’t Save")) {
        "Save" => "save",
        "Don’t Save" => "discard",
        _ => "cancel",
    }
}

#[tauri::command]
fn set_dirty(state: State<AppState>, dirty: bool) {
    state.dirty.store(dirty, SeqCst);
}

#[tauri::command]
fn finish_close(app: AppHandle, proceed: bool) {
    if proceed {
        app.exit(0);
    }
}

/// `window.close()` does nothing in a web view, so Close Tab without a tab comes here.
#[tauri::command]
fn close_window(window: WebviewWindow) -> Reply<()> {
    window.close().map_err(|e| e.to_string())
}

#[tauri::command]
fn open_external(app: AppHandle, url: String) -> Reply<()> {
    let ok = ["http://", "https://", "mailto:"].iter().any(|p| url.to_lowercase().starts_with(p));
    if !ok {
        return Err("Unsupported link".into());
    }
    app.opener().open_url(url, None::<&str>).map_err(|e| e.to_string())
}

#[tauri::command]
fn set_auto_save(item: State<AutoSaveItem>, on: bool) -> Reply<()> {
    item.0.set_checked(on).map_err(|e| e.to_string())
}

#[tauri::command]
fn set_theme(app: AppHandle, items: State<ThemeItems>, theme: String) -> Reply<()> {
    let native = match theme.as_str() {
        "system" => None,
        "light" => Some(Theme::Light),
        "dark" => Some(Theme::Dark),
        _ => return Err("Unknown theme".into()),
    };
    for (name, item) in &items.0 {
        item.set_checked(*name == theme).map_err(|e| e.to_string())?;
    }
    app.set_theme(native);
    Ok(())
}

/// Quits after the page has asked about every unsaved document.
fn request_quit(app: &AppHandle) {
    let state = app.state::<AppState>();
    if state.dialogs.load(SeqCst) > 0 {
        return background::show(app);
    }
    if !state.is_ready() {
        return app.exit(0);
    }
    if state.dirty.load(SeqCst) {
        background::show(app);
    }
    let _ = app.emit_to("main", "close-request", ());
    // The page answers at once when nothing is unsaved. If it hangs, quitting still has to work.
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(2));
        if !app.state::<AppState>().dirty.load(SeqCst) {
            app.exit(0);
        }
    });
}

fn menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let item = |label: &str, id: &str, keys: &str| {
        let b = MenuItemBuilder::with_id(id, label);
        if keys.is_empty() { b } else { b.accelerator(keys) }.build(app)
    };
    let export = SubmenuBuilder::new(app, "Export")
        .items(&[&item("PDF…", "export-pdf", "CmdOrCtrl+Shift+E")?, &item("PNG…", "export-png", "")?, &item("SVG…", "export-svg", "")?, &item("HTML…", "export-html", "")?]).build()?;
    let auto_save = CheckMenuItemBuilder::with_id("auto-save", "Auto Save").checked(true).build(app)?;
    let file = SubmenuBuilder::new(app, "File")
        .items(&[&item("New Canvas", "new-canvas", "CmdOrCtrl+N")?, &item("New Markdown Document", "new-markdown", "CmdOrCtrl+Shift+M")?, &item("New HTML Document", "new-html", "CmdOrCtrl+Shift+H")?])
        .separator().item(&item("Open…", "open", "CmdOrCtrl+O")?)
        .separator().items(&[&item("Save", "save", "CmdOrCtrl+S")?, &item("Save As…", "save-as", "CmdOrCtrl+Shift+S")?]).item(&auto_save).item(&export)
        .separator().item(&item("Change Library Folder…", "change-library", "")?).item(&item("MCP Server…", "mcp-settings", "")?)
        .separator().item(&item("Close Tab", "close-tab", "CmdOrCtrl+W")?);
    app.manage(AutoSaveItem(auto_save));
    #[cfg(not(target_os = "macos"))]
    let file = file.separator().item(&item("Quit", "quit", "CmdOrCtrl+Q")?);
    let edit = SubmenuBuilder::new(app, "Edit")
        .items(&[&item("Undo", "undo", "CmdOrCtrl+Z")?, &item("Redo", "redo", "CmdOrCtrl+Shift+Z")?])
        .separator().cut().copy().paste().select_all().build()?;
    let mut themes = Vec::new();
    for (name, label) in [("system", "Use System Theme"), ("light", "Light"), ("dark", "Dark")] {
        themes.push((name, CheckMenuItemBuilder::with_id(format!("theme-{name}"), label).checked(name == "system").build(app)?));
    }
    let panels = SubmenuBuilder::new(app, "View").items(&[&item("Show or Hide Sidebar", "toggle-sidebar", "CmdOrCtrl+Backslash")?, &item("Show or Hide Pages and Layers", "toggle-layers", "CmdOrCtrl+Alt+L")?, &item("Show or Hide Properties", "toggle-properties", "CmdOrCtrl+Alt+P")?]);
    let view = themes.iter().fold(panels.separator(), |menu, (_, item)| menu.item(item)).build()?;
    app.manage(ThemeItems(themes));
    let window = SubmenuBuilder::new(app, "Window").minimize().maximize().fullscreen().build()?;
    let bar = MenuBuilder::new(app);
    #[cfg(target_os = "macos")]
    let bar = {
        let package = app.package_info();
        let about = AboutMetadata { name: Some(package.name.clone()), version: Some(package.version.to_string()), ..Default::default() };
        bar.item(&SubmenuBuilder::new(app, &package.name).about_with_text(format!("About {}", package.name), Some(about)).separator().services().separator()
            .hide_with_text(format!("Hide {}", package.name)).hide_others().show_all().separator()
            .item(&item(&format!("Quit {}", package.name), "quit", "CmdOrCtrl+Q")?).build()?)
    };
    bar.items(&[&file.build()?, &edit, &view, &window]).build()
}

/// Documents named on the command line, which are relative to the folder the command ran in.
fn document_args(args: &[String], cwd: &Path) -> Vec<PathBuf> {
    args.iter().skip(1).filter(|a| !a.starts_with('-')).map(|a| cwd.join(a)).filter(|p| files::kind_of(p).is_some()).collect()
}

/// The system asks here when quitting from the Dock, logging out or shutting down. The window library
/// does not answer, which would end the app without a word about unsaved documents.
#[cfg(target_os = "macos")]
mod terminate {
    use super::*;
    use objc2::runtime::{AnyObject, Imp, Sel};
    use objc2::{ffi, sel, MainThreadMarker};
    use objc2_app_kit::NSApplication;
    use std::sync::OnceLock;

    static APP: OnceLock<AppHandle> = OnceLock::new();

    extern "C-unwind" fn should_terminate(_: *mut AnyObject, _: Sel, _: *mut AnyObject) -> usize {
        const CANCEL: usize = 0;
        const NOW: usize = 1;
        match APP.get() {
            Some(app) if app.state::<AppState>().dirty.load(SeqCst) => {
                request_quit(app);
                CANCEL
            }
            _ => NOW,
        }
    }

    pub fn install(app: &AppHandle) {
        let _ = APP.set(app.clone());
        let Some(delegate) = MainThreadMarker::new().and_then(|m| NSApplication::sharedApplication(m).delegate()) else { return };
        let object: &AnyObject = (*delegate).as_ref();
        // Safety: the signature matches applicationShouldTerminate:, which takes an object and returns an NSUInteger.
        unsafe {
            let imp: Imp = std::mem::transmute(should_terminate as extern "C-unwind" fn(_, _, _) -> _);
            ffi::class_addMethod(object.class() as *const _ as *mut _, sel!(applicationShouldTerminate:), imp, c"Q@:@".as_ptr());
        }
    }
}

pub fn run() {
    #[allow(unused_mut)]
    let mut context = tauri::generate_context!();
    #[cfg(debug_assertions)]
    debug::prepare(&mut context);

    let args: Vec<String> = std::env::args().collect();
    let at_login = args.iter().any(|a| a == background::ARG);
    if at_login {
        context.config_mut().app.windows.iter_mut().for_each(|w| w.visible = false);
    }

    let commands: fn(Invoke<Wry>) -> bool = tauri::generate_handler![
        ready, open_dialog, open_dropped, read_dropped, save, set_preview, drop_preview, svg_to_png, svg_to_pdf, save_export, confirm_close, set_dirty, finish_close, close_window, open_external, set_theme, set_auto_save,
        svg_to_pdf_pages, render_png, render_pdf, show_window,
        typefaces::font_list, typefaces::font_file, typefaces::font_import, typefaces::font_remove, typefaces::font_catalog, typefaces::font_google, mcp::mcp_add_font,
        recent::recent_files, recent::note_recent, recent::open_recent,
        mcp::mcp_register, mcp::mcp_reply, mcp::mcp_status, mcp::mcp_set_enabled, mcp::mcp_set_always_on, mcp::mcp_set_port, mcp::mcp_disconnect,
        mcp::mcp_approvals, mcp::mcp_approval_reply, mcp::mcp_open_path, mcp::mcp_read_file, mcp::mcp_write_path,
        library::library_change, library::mcp_set_library, workspace::library, workspace::list_dir, workspace::create_entry, workspace::create_document, workspace::rename_entry,
        workspace::move_entry, workspace::trash_entry, workspace::confirm_trash, workspace::open_entry, workspace::read_entry, workspace::reveal_entry,
        sync::sync_offered, sync::sync_status, sync::sync_sign_in, sync::sync_cancel, sync::sync_sign_out, sync::sync_set_workspace, sync::sync_now
    ];
    #[allow(unused_mut)]
    let mut builder = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, args, cwd| {
            if args.iter().any(|a| a == background::ARG) {
                return;
            }
            background::show(app);
            open_paths(app, document_args(&args, Path::new(&cwd)));
        }))
        .plugin(renamed::plugin())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(background::plugin())
        .plugin(mcp::init())
        // The web view's own menu offers Reload, which would throw away every open document.
        .plugin(tauri::plugin::Builder::<Wry>::new("stay").on_navigation(|webview, url| {
            let own = url.scheme() == "tauri" || url.host_str() == Some("tauri.localhost");
            tauri::is_dev() || webview.label() != "main" || !own || !webview.state::<AppState>().is_ready()
        }).build())
        .manage(AppState::default())
        .manage(Previews::default())
        .manage(workspace::Workspaces::default())
        .register_asynchronous_uri_scheme_protocol("preview", |ctx, req, responder| {
            let app = ctx.app_handle().clone();
            tauri::async_runtime::spawn_blocking(move || responder.respond(app.state::<Previews>().respond(&req)));
        })
        .menu(menu)
        .on_menu_event(|app, e| match e.id().as_ref() {
            "quit" => request_quit(app),
            "show" => background::show(app),
            id if !id.starts_with("theme-") && app.state::<AppState>().dialogs.load(SeqCst) > 0 => {}
            id => { let _ = app.emit_to("main", "command", id); }
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            match event {
                WindowEvent::CloseRequested { api, .. } => {
                    api.prevent_close();
                    if background::always_on(window.app_handle()) {
                        background::hide(window.app_handle());
                    } else {
                        request_quit(window.app_handle());
                    }
                }
                WindowEvent::Resized(_) => {
                    let (app, now) = (window.app_handle(), window.is_fullscreen().unwrap_or(false));
                    if window.state::<AppState>().fullscreen.swap(now, SeqCst) != now {
                        // The page leaves no room for the window buttons in full screen.
                        if let Some(w) = app.get_webview_window("main") {
                            let _ = w.eval(format!("document.documentElement.toggleAttribute('data-fullscreen', {now})"));
                        }
                        if !now {
                            background::left_fullscreen(app);
                        }
                    }
                }
                WindowEvent::Focused(true) => sync::wake(window.app_handle()),
                WindowEvent::DragDrop(DragDropEvent::Drop { paths, .. }) => {
                    let state = window.state::<AppState>();
                    paths.iter().filter(|p| p.is_file()).for_each(|p| state.approve(p));
                }
                _ => {}
            }
        })
        // Windows that render untrusted HTML have the same scripts injected, so only the app window may call in.
        .invoke_handler(move |invoke| {
            if invoke.message.webview_ref().label() == "main" {
                return commands(invoke);
            }
            invoke.resolver.reject("Not allowed");
            true
        })
        .setup(move |app| {
            typefaces::start(app.handle());
            sync::start(app.handle());
            export::warm_up();
            if !background::start(app.handle(), at_login) {
                app.handle().exit(0);
            }
            let cwd = std::env::current_dir().unwrap_or_default();
            open_paths(app.handle(), document_args(&args, &cwd));
            #[cfg(target_os = "macos")]
            terminate::install(app.handle());
            #[cfg(debug_assertions)]
            debug::start(app.handle());
            Ok(())
        });
    #[cfg(target_os = "macos")]
    {
        builder = builder.activate_ignoring_other_apps(!at_login && !hidden_for_tests()).on_web_content_process_terminate(|webview| {
            if webview.label() == "main" {
                // The page crashed and its documents are gone. Start it again instead of leaving a blank window.
                webview.state::<AppState>().page.lock().unwrap().ready = false;
                let _ = webview.reload();
            }
        });
    }
    #[allow(unused_mut)]
    let mut app = builder.build(context).expect("the app could not start");
    #[cfg(target_os = "macos")]
    if at_login || hidden_for_tests() {
        app.set_activation_policy(tauri::ActivationPolicy::Accessory);
    }
    app.run(|_app, _event| {
        #[cfg(target_os = "macos")]
        match _event {
            tauri::RunEvent::Opened { urls } => {
                if _app.state::<AppState>().is_ready() {
                    background::show(_app);
                }
                open_paths(_app, urls.iter().filter_map(|u| u.to_file_path().ok()).collect());
            }
            tauri::RunEvent::Reopen { .. } => background::show(_app),
            _ => {}
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn command_line_documents_are_relative_to_the_calling_folder() {
        let args = ["canvas", "--background", "note.md", "/abs/b.board", "photo.png"].map(String::from);
        assert_eq!(document_args(&args, Path::new("/work")), [PathBuf::from("/work/note.md"), PathBuf::from("/abs/b.board")]);
        assert!(document_args(&args[..1], Path::new("/work")).is_empty());
    }
}
