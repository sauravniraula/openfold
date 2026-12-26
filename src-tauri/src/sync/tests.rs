use super::client::CloudFile;
use super::*;
use http_body_util::{BodyExt, Full};
use hyper::body::{Bytes, Incoming};
use hyper::{Method, Request, Response};
use hyper_util::rt::TokioIo;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet, VecDeque};
use std::fs;

const WS: &str = "team";
type Tree = BTreeMap<String, String>;

fn sha(data: &[u8]) -> String {
    Sha256::digest(data).iter().map(|b| format!("{b:02x}")).collect()
}

fn tree<const N: usize>(files: [(&str, &str); N]) -> Tree {
    files.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
}

// ---- A server with the rules of cloud/src/files.ts, in memory

#[derive(Default)]
struct Cloud {
    url: String,
    seq: u64,
    next: u64,
    files: BTreeMap<String, (CloudFile, Vec<u8>)>,
    /// Everything that was ever stored.
    history: HashSet<String>,
    roles: HashMap<(String, String), String>,
    names: HashMap<String, String>,
    tokens: HashMap<String, String>,
    offline: bool,
    /// What happens to the next requests whose method and path contain this: the answer gets lost, or an error code.
    faults: Vec<(String, Option<&'static str>)>,
    /// Requests that changed something.
    writes: Vec<String>,
    asked: usize,
    /// Answers of the token route, and where the browser is sent.
    device: VecDeque<Value>,
    polled: Vec<Instant>,
    link: Option<String>,
    /// People have it open, and the room ends every version with this.
    room: Option<(String, String)>,
    /// Happens while a content is on its way.
    meanwhile: Option<Box<dyn FnOnce() + Send>>,
    /// Somebody else writes this to a file at the moment it is asked to be deleted.
    late: Option<&'static str>,
}

struct Server(Arc<Mutex<Cloud>>, tokio::task::JoinHandle<()>);

impl Drop for Server {
    fn drop(&mut self) {
        self.1.abort();
    }
}

fn refuse(code: &str) -> (u16, Value) {
    let status = match code { "signed-out" => 401, "forbidden" => 403, "not-found" => 404, "conflict" => 412, "name-taken" => 409, "bad-name" => 422, "too-large" => 413, "too-many" => 429, "unavailable" => 503, _ => 400 };
    (status, json!({ "error": { "code": code, "message": format!("Refused: {code}.") } }))
}

fn describe(f: &CloudFile) -> Value {
    json!({ "id": f.id, "workspace": f.workspace, "parent": f.parent, "name": f.name, "kind": f.kind, "size": f.size, "version": f.version, "seq": f.seq, "updated": 5, "updatedBy": null, "deleted": f.deleted })
}

impl Cloud {
    fn taken(&self, ws: &str, parent: Option<&str>, name: &str, but: Option<&str>) -> bool {
        self.files.values().any(|(f, _)| !f.deleted && f.workspace == ws && f.parent.as_deref() == parent && f.name.to_lowercase() == name.to_lowercase() && Some(f.id.as_str()) != but)
    }

    fn folder(&self, ws: &str, id: Option<&str>) -> bool {
        id.is_none_or(|id| self.files.get(id).is_some_and(|(f, _)| f.folder() && !f.deleted && f.workspace == ws))
    }

    fn raise(&mut self) -> u64 {
        self.seq += 1;
        self.seq
    }

    fn create(&mut self, ws: &str, parent: Option<&str>, name: &str, data: Option<&[u8]>) -> Result<CloudFile, &'static str> {
        if name.starts_with(['.', ' ']) || name.contains(['/', '?', '*']) { return Err("bad-name") }
        if !self.folder(ws, parent) { return Err("not-found") }
        if self.taken(ws, parent, name, None) { return Err("name-taken") }
        self.next += 1;
        let kind = if data.is_none() { "folder" } else { files::kind_of(Path::new(name)).unwrap_or("other") };
        let file = CloudFile { id: format!("f{}", self.next), workspace: ws.into(), parent: parent.map(Into::into), name: name.into(), kind: kind.into(), size: data.map_or(0, |d| d.len() as u64), version: data.map(sha), seq: self.raise(), deleted: false };
        let data = data.unwrap_or_default().to_vec();
        self.history.insert(String::from_utf8_lossy(&data).into_owned());
        self.files.insert(file.id.clone(), (file.clone(), data));
        Ok(file)
    }

    fn write(&mut self, id: &str, data: &[u8]) -> CloudFile {
        let mut data = data.to_vec();
        if let Some((_, end)) = self.room.as_ref().filter(|(open, end)| open == id && !data.ends_with(end.as_bytes())) {
            data.extend(end.as_bytes());
        }
        let seq = self.raise();
        self.history.insert(String::from_utf8_lossy(&data).into_owned());
        let (file, old) = self.files.get_mut(id).unwrap();
        (file.version, file.size, file.seq) = (Some(sha(&data)), data.len() as u64, seq);
        *old = data;
        file.clone()
    }

    fn change(&mut self, id: &str, name: Option<&str>, parent: Option<Option<&str>>) -> Result<CloudFile, &'static str> {
        let old = self.files.get(id).filter(|(f, _)| !f.deleted).ok_or("not-found")?.0.clone();
        let (name, parent) = (name.unwrap_or(&old.name).to_owned(), parent.map_or(old.parent.clone(), |p| p.map(Into::into)));
        if old.kind != "folder" && old.kind != "other" && files::kind_of(Path::new(&name)) != Some(&old.kind) { return Err("bad-name") }
        if !self.folder(&old.workspace, parent.as_deref()) { return Err("not-found") }
        let mut up = parent.clone();
        while let Some(p) = up {
            if p == id { return Err("bad-request") }
            up = self.files[&p].0.parent.clone();
        }
        if self.taken(&old.workspace, parent.as_deref(), &name, Some(id)) { return Err("name-taken") }
        let seq = self.raise();
        let file = &mut self.files.get_mut(id).unwrap().0;
        (file.name, file.parent, file.seq) = (name, parent, seq);
        Ok(file.clone())
    }

    fn delete(&mut self, id: &str) {
        let seq = self.raise();
        let mut todo = vec![id.to_owned()];
        while let Some(id) = todo.pop() {
            todo.extend(self.files.values().filter(|(f, _)| !f.deleted && f.parent.as_deref() == Some(&id)).map(|(f, _)| f.id.clone()));
            let file = &mut self.files.get_mut(&id).unwrap().0;
            (file.deleted, file.seq) = (true, seq);
        }
    }

    fn path(&self, id: &str) -> String {
        let file = &self.files[id].0;
        file.parent.as_ref().map_or(file.name.clone(), |p| format!("{}/{}", self.path(p), file.name))
    }

    fn id(&self, path: &str) -> String {
        self.files.values().find(|(f, _)| !f.deleted && self.path(&f.id) == path).unwrap_or_else(|| panic!("no {path} in the cloud")).0.id.clone()
    }

    /// Folders are shown with a slash.
    fn tree(&self, ws: &str) -> Tree {
        self.files.values().filter(|(f, _)| !f.deleted && f.workspace == ws).map(|(f, d)| if f.folder() { (self.path(&f.id) + "/", String::new()) } else { (self.path(&f.id), String::from_utf8_lossy(d).into_owned()) }).collect()
    }

    fn answer(&mut self, method: &Method, path: &str, query: &HashMap<String, String>, bearer: Option<&str>, tag: Option<&str>, body: &[u8]) -> (u16, Value, Option<Vec<u8>>) {
        let ok = |v: Value| (200, v, None);
        let no = |code: &str| { let (status, body) = refuse(code); (status, body, None) };
        let parts: Vec<&str> = path.trim_start_matches('/').split('/').collect();
        let json: Value = serde_json::from_slice(body).unwrap_or_default();
        if parts[1] == "auth" {
            return match parts[2..] {
                ["device", "code"] => {
                    assert_eq!(json, json!({ "client_id": "openpleat-desktop" }));
                    let link = self.link.clone().unwrap_or(format!("{}/device", self.url));
                    ok(json!({ "device_code": "dev", "user_code": "ABCD2345", "verification_uri": link, "verification_uri_complete": format!("{link}?user_code=ABCD2345"), "expires_in": 60, "interval": 1 }))
                }
                ["device", "token"] => {
                    assert_eq!(json, json!({ "grant_type": "urn:ietf:params:oauth:grant-type:device_code", "device_code": "dev", "client_id": "openpleat-desktop" }));
                    self.polled.push(Instant::now());
                    let next = self.device.pop_front().unwrap_or(json!("authorization_pending"));
                    match next.as_str() {
                        Some(error) => (400, json!({ "error": error, "error_description": "…" }), None),
                        None => ok(next),
                    }
                }
                ["sign-out"] => {
                    let known = bearer.is_some_and(|t| self.tokens.remove(t).is_some());
                    ok(json!({ "success": known }))
                }
                _ => no("not-found"),
            };
        }
        let Some(user) = bearer.and_then(|t| self.tokens.get(t)).cloned() else { return no("signed-out") };
        if parts[2..] == ["me"] {
            let mut all: Vec<Value> = self.roles.iter().filter(|((u, _), _)| *u == user).map(|((_, w), role)| json!({ "id": w, "name": self.names.get(w).unwrap_or(w), "role": role })).collect();
            all.sort_by_key(|w| w["id"].to_string());
            return ok(json!({ "user": { "id": user, "name": user, "email": format!("{user}@example.com"), "image": null }, "workspaces": all }));
        }
        let ws = parts[3];
        let Some(role) = self.roles.get(&(user, ws.to_owned())).cloned() else { return no("not-found") };
        if *method != Method::GET {
            if role == "viewer" { return no("forbidden") }
            self.writes.push(format!("{method} {path}"));
        }
        let done = |r: Result<CloudFile, &'static str>| r.map_or_else(no, |f| ok(describe(&f)));
        let there = parts.get(5).and_then(|id| self.files.get(*id)).filter(|(f, _)| !f.deleted && f.workspace == ws).cloned();
        match (method, &parts[4..]) {
            (&Method::GET, ["changes"]) => {
                let since: u64 = query["since"].parse().unwrap();
                let mut all: Vec<&CloudFile> = self.files.values().map(|(f, _)| f).filter(|f| f.workspace == ws && f.seq > since && (since > 0 || !f.deleted)).collect();
                all.sort_by_key(|f| f.seq);
                // Small pages, which never end within one seq.
                let end = all.get(4).map_or(u64::MAX, |f| f.seq);
                let more = all.last().is_some_and(|f| f.seq > end);
                all.retain(|f| f.seq <= end);
                ok(json!({ "files": all.iter().map(|f| describe(f)).collect::<Vec<_>>(), "seq": if more { end } else { self.seq.max(since) }, "more": more }))
            }
            (&Method::POST, ["files"]) => {
                let r = self.create(ws, query.get("parent").map(String::as_str), &query["name"], (query.get("folder").map(String::as_str) != Some("1")).then_some(body));
                done(r)
            }
            (&Method::GET, ["files", _, "content"]) => {
                self.meanwhile.take().into_iter().for_each(|f| f());
                there.map_or_else(|| no("not-found"), |(f, d)| (200, json!(f.version), Some(d)))
            }
            (&Method::PUT, ["files", id, "content"]) => match there {
                None => no("not-found"),
                Some((f, _)) if f.version.as_ref().map(|v| format!("\"{v}\"")).as_deref() != tag => {
                    let (status, mut body) = refuse("conflict");
                    body["file"] = describe(&f);
                    (status, body, None)
                }
                Some(_) => { let f = self.write(id, body); ok(describe(&f)) }
            },
            (&Method::PATCH, ["files", id]) => {
                let r = self.change(id, json["name"].as_str(), json.get("parent").map(|p| p.as_str()));
                done(r)
            }
            (&Method::DELETE, ["files", id]) => match there {
                None => no("not-found"),
                Some((f, _)) => {
                    let now = self.late.take().map_or(f.version.clone(), |text| self.write(id, text.as_bytes()).version);
                    if tag.is_some() && now.as_ref().map(|v| format!("\"{v}\"")).as_deref() != tag {
                        let (status, mut body) = refuse("conflict");
                        body["file"] = describe(&self.files[*id].0);
                        return (status, body, None);
                    }
                    self.delete(id);
                    ok(describe(&f))
                }
            },
            _ => no("not-found"),
        }
    }
}

async fn answer(cloud: Arc<Mutex<Cloud>>, request: Request<Incoming>) -> Result<Response<Full<Bytes>>, String> {
    let (head, body) = request.into_parts();
    let body = body.collect().await.map_err(|e| e.to_string())?.to_bytes();
    let path = percent_encoding::percent_decode_str(head.uri.path()).decode_utf8_lossy().into_owned();
    let query: HashMap<String, String> = url::form_urlencoded::parse(head.uri.query().unwrap_or_default().as_bytes()).into_owned().collect();
    let header = |k: &str| head.headers.get(k).and_then(|v| v.to_str().ok());
    let mut cloud = cloud.lock().unwrap();
    cloud.asked += 1;
    if cloud.offline {
        return Err("offline".into());
    }
    let line = format!("{} {path}", head.method);
    let fault = cloud.faults.iter().position(|(part, _)| line.contains(part)).map(|i| cloud.faults.remove(i).1);
    if let Some(Some(code)) = fault {
        let (status, body) = refuse(code);
        return Ok(Response::builder().status(status).body(Full::from(body.to_string())).unwrap());
    }
    let (status, value, data) = cloud.answer(&head.method, &path, &query, header("authorization").and_then(|v| v.strip_prefix("Bearer ")), header("if-match"), &body);
    if fault.is_some() {
        return Err("the answer got lost".into());
    }
    let reply = Response::builder().status(status);
    Ok(match data {
        Some(data) => reply.header("etag", format!("W/\"{}\"", value.as_str().unwrap())).body(Full::from(data)),
        None => reply.header("content-type", "application/json").body(Full::from(value.to_string())),
    }.unwrap())
}

impl Server {
    async fn start() -> Server {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut cloud = Cloud { url: format!("http://{}", listener.local_addr().unwrap()), ..Cloud::default() };
        for (user, role) in [("maya", "owner"), ("ben", "member"), ("vic", "viewer")] {
            cloud.roles.insert((user.into(), WS.into()), role.into());
            cloud.tokens.insert(format!("{user}-token"), user.into());
        }
        cloud.names.insert(WS.into(), "Team".into());
        let cloud = Arc::new(Mutex::new(cloud));
        let shared = cloud.clone();
        let task = tokio::spawn(async move {
            loop {
                let (stream, _) = listener.accept().await.unwrap();
                let cloud = shared.clone();
                tokio::spawn(async move {
                    let service = hyper::service::service_fn(move |r| answer(cloud.clone(), r));
                    let _ = hyper::server::conn::http1::Builder::new().serve_connection(TokioIo::new(stream), service).await;
                });
            }
        });
        Server(cloud, task)
    }

    fn with<T>(&self, f: impl FnOnce(&mut Cloud) -> T) -> T {
        f(&mut self.0.lock().unwrap())
    }
    fn url(&self) -> Url {
        Url::parse(&self.with(|c| c.url.clone())).unwrap()
    }
    fn tree(&self) -> Tree {
        self.with(|c| c.tree(WS))
    }
    /// Somebody else works in the browser.
    fn put(&self, path: &str, data: &str) {
        self.with(|c| {
            let (parent, name) = path.rsplit_once('/').map_or((None, path), |(p, n)| (Some(c.id(p)), n));
            match c.tree(WS).contains_key(path) {
                true => { let id = c.id(path); c.write(&id, data.as_bytes()); }
                false => { c.create(WS, parent.as_deref(), name, Some(data.as_bytes())).unwrap(); }
            }
        })
    }
    fn mkdir(&self, path: &str) {
        self.with(|c| { let (parent, name) = path.rsplit_once('/').map_or((None, path), |(p, n)| (Some(c.id(p)), n)); c.create(WS, parent.as_deref(), name, None).unwrap(); })
    }
    fn mv(&self, from: &str, to: &str) {
        self.with(|c| { let (parent, name) = to.rsplit_once('/').map_or((None, to), |(p, n)| (Some(c.id(p)), n)); let id = c.id(from); c.change(&id, Some(name), Some(parent.as_deref())).unwrap(); })
    }
    fn rm(&self, path: &str) {
        self.with(|c| { let id = c.id(path); c.delete(&id) })
    }
    fn id(&self, path: &str) -> String {
        self.with(|c| c.id(path))
    }
    fn writes(&self) -> Vec<String> {
        self.with(|c| std::mem::take(&mut c.writes))
    }
    fn fault(&self, part: &str, code: Option<&'static str>) {
        self.with(|c| c.faults.push((part.into(), code)));
    }
}

// ---- A computer with a synced folder

struct Computer {
    dir: tempfile::TempDir,
    folder: Folder,
    cloud: Client,
    person: String,
    role: &'static str,
}

impl Computer {
    fn new(server: &Server, person: &str) -> Computer {
        let dir = tempfile::Builder::new().prefix("sync").tempdir().unwrap();
        fs::create_dir_all(dir.path().join("library")).unwrap();
        fs::create_dir_all(dir.path().join("trash")).unwrap();
        let folder = Folder::make(&files::resolve(&dir.path().join("library")), "Team", &format!("mark-{person}")).unwrap();
        Computer { dir, folder, cloud: Client::new(&server.url(), &format!("{person}-token")).unwrap(), person: person.into(), role: if person == "vic" { "viewer" } else { "member" } }
    }

    fn library(&self) -> PathBuf {
        files::resolve(&self.dir.path().join("library"))
    }
    fn at(&self, path: &str) -> PathBuf {
        self.library().join("Team").join(path)
    }

    async fn run(&mut self, fetch: bool, look: bool, quiet: Duration) -> Result<Outcome, Stop> {
        let (library, trash) = (self.library(), self.dir.path().join("trash"));
        let to_trash = move |p: &Path| {
            let n = fs::read_dir(&trash).unwrap().count();
            fs::rename(p, trash.join(format!("{n} {}", files::file_name(p)))).map_err(|e| e.to_string())
        };
        let workspace = Workspace { id: WS.into(), name: "Team".into(), role: self.role.into() };
        let job = Job { cloud: &self.cloud, workspace: &workspace, library: &library, person: &self.person, trash: &to_trash, busy: &|| (), quiet, fetch, look };
        engine::run(&job, &mut self.folder).await
    }
    async fn try_sync(&mut self) -> Result<Outcome, Stop> {
        self.run(true, true, Duration::ZERO).await
    }
    async fn sync(&mut self) -> Vec<String> {
        let out = self.try_sync().await.unwrap();
        assert_eq!(out.wait, None);
        out.notes
    }
    /// As after a start of the app: only what was stored is known.
    fn restart(&mut self) {
        let file = self.dir.path().join("state.json");
        self.folder.save(&file).unwrap();
        self.folder = Folder::load(&file, &self.folder.mark);
    }

    fn put(&self, path: &str, data: &str) {
        fs::create_dir_all(self.at(path).parent().unwrap()).unwrap();
        fs::write(self.at(path), data).unwrap();
    }
    fn mv(&self, from: &str, to: &str) {
        fs::rename(self.at(from), self.at(to)).unwrap();
    }
    fn rm(&self, path: &str) {
        let path = self.at(path);
        if path.is_dir() { fs::remove_dir_all(path) } else { fs::remove_file(path) }.unwrap();
    }
    fn tree(&self) -> Tree {
        list(&self.library().join("Team"))
    }
    fn trash(&self) -> Tree {
        list(&self.dir.path().join("trash"))
    }
    fn conflicts(&self) -> Vec<String> {
        self.folder.conflicts.iter().map(|c| c.path.clone()).collect()
    }
}

fn list(root: &Path) -> Tree {
    let (mut all, mut todo) = (Tree::new(), vec![PathBuf::new()]);
    while let Some(dir) = todo.pop() {
        for e in fs::read_dir(root.join(&dir)).unwrap().flatten() {
            let path = dir.join(e.file_name());
            let shown = path.to_string_lossy().replace('\\', "/");
            if e.file_name().to_string_lossy() == ".openpleat-sync" {
                continue;
            }
            if e.file_type().unwrap().is_dir() {
                all.insert(shown + "/", String::new());
                todo.push(path);
            } else {
                all.insert(shown, fs::read_to_string(e.path()).unwrap_or_default());
            }
        }
    }
    all
}

/// Both sides are the same, and another run has nothing to do.
async fn same(server: &Server, computers: &mut [&mut Computer]) -> Tree {
    server.writes();
    for c in computers.iter_mut() {
        assert_eq!(c.sync().await, Vec::<String>::new());
        assert_eq!(c.tree(), server.tree());
    }
    assert_eq!(server.writes(), Vec::<String>::new());
    server.tree()
}

#[tokio::test]
async fn first_download_and_first_upload() {
    let server = Server::start().await;
    server.mkdir("docs");
    server.mkdir("docs/deep");
    for i in 0..12 {
        server.put(&format!("docs/deep/{i}.md"), &format!("text {i}"));
    }
    server.put("Plan.board", "{}");
    server.put("empty.md", "");
    let (mut a, mut b) = (Computer::new(&server, "maya"), Computer::new(&server, "ben"));
    a.put("mine/own.md", "own");
    a.put("photo.png", "png");
    // The same on both sides already.
    a.put("Plan.board", "{}");
    assert_eq!(a.sync().await, Vec::<String>::new());
    assert_eq!(server.writes().len(), 3, "a folder, its file and the picture");
    b.sync().await;
    let all = same(&server, &mut [&mut a, &mut b]).await;
    assert_eq!((all.len(), all["mine/own.md"].as_str(), all["docs/deep/11.md"].as_str()), (19, "own", "text 11"));
    assert!(a.conflicts().is_empty() && b.conflicts().is_empty());
}

#[tokio::test]
async fn changes_go_both_ways() {
    let server = Server::start().await;
    let (mut a, mut b) = (Computer::new(&server, "maya"), Computer::new(&server, "ben"));
    a.put("one.md", "1");
    a.put("two.md", "2");
    a.put("docs/three.md", "3");
    a.sync().await;
    b.sync().await;
    let ids = ["one.md", "two.md", "docs/three.md"].map(|p| server.id(p));

    a.put("one.md", "1a");
    b.put("two.md", "2b");
    b.put("docs/new.md", "n");
    a.rm("docs/three.md");
    a.sync().await;
    b.sync().await;
    a.sync().await;
    assert_eq!(same(&server, &mut [&mut a, &mut b]).await, tree([("one.md", "1a"), ("two.md", "2b"), ("docs/", ""), ("docs/new.md", "n")]));
    assert_eq!([&ids[0], &ids[1]], [&server.id("one.md"), &server.id("two.md")]);
    // What somebody else deleted can be taken out of the trash.
    assert_eq!(b.trash(), tree([("0 three.md", "3")]));
}

#[tokio::test]
async fn renames_and_moves_keep_the_file() {
    let server = Server::start().await;
    let (mut a, mut b) = (Computer::new(&server, "maya"), Computer::new(&server, "ben"));
    for (p, t) in [("one.md", "1"), ("two.md", "2"), ("docs/x.md", "x"), ("docs/deep/y.md", "y"), ("other/z.md", "z")] {
        a.put(p, t);
    }
    a.sync().await;
    b.sync().await;
    let ids = ["one.md", "two.md", "docs", "docs/deep", "docs/x.md", "docs/deep/y.md"].map(|p| server.id(p));
    server.writes();

    // Here: a new name, a move with an edit, a folder with everything in it, and only another case.
    a.mv("one.md", "uno.md");
    a.mv("two.md", "other/two.md");
    a.put("other/two.md", "2 edited");
    a.mv("docs", "other/papers");
    a.mv("other/z.md", "other/Z.md");
    a.sync().await;
    assert!(server.writes().iter().all(|w| w.starts_with("PATCH") || w.starts_with("PUT")));
    b.sync().await;
    let now = ["uno.md", "other/two.md", "other/papers", "other/papers/deep", "other/papers/x.md", "other/papers/deep/y.md"].map(|p| server.id(p));
    assert_eq!(ids, now);
    same(&server, &mut [&mut a, &mut b]).await;
    assert!(b.trash().is_empty());

    // There, on top of a rename and an edit here.
    server.mv("other/papers", "papers");
    server.mv("uno.md", "papers/eins.md");
    server.mv("other/Z.md", "other/z.md");
    b.put("other/papers/x.md", "x edited");
    b.mv("uno.md", "one again.md");
    b.sync().await;
    a.sync().await;
    let all = same(&server, &mut [&mut a, &mut b]).await;
    assert_eq!(all, tree([("other/", ""), ("other/two.md", "2 edited"), ("other/z.md", "z"), ("papers/", ""), ("papers/deep/", ""), ("papers/deep/y.md", "y"), ("papers/x.md", "x edited"), ("papers/eins.md", "1")]));
    assert_eq!(ids[0], server.id("papers/eins.md"));
}

#[tokio::test]
async fn names_can_be_swapped_and_folders_turned_inside_out() {
    let server = Server::start().await;
    let (mut a, mut b) = (Computer::new(&server, "maya"), Computer::new(&server, "ben"));
    for (p, t) in [("a.md", "a"), ("b.md", "b"), ("one/1.md", "1"), ("two/2.md", "2")] {
        a.put(p, t);
    }
    a.sync().await;
    b.sync().await;
    server.mv("a.md", "tmp.md");
    server.mv("b.md", "a.md");
    server.mv("tmp.md", "b.md");
    server.mv("one", "two/one");
    b.mv("two", "one/two");
    b.sync().await;
    b.sync().await;
    a.sync().await;
    assert_eq!(same(&server, &mut [&mut a, &mut b]).await, tree([("a.md", "b"), ("b.md", "a"), ("two/", ""), ("two/2.md", "2"), ("two/one/", ""), ("two/one/1.md", "1")]));
    assert!(b.conflicts().is_empty() && b.trash().is_empty());
}

#[tokio::test]
async fn both_changed_leaves_both() {
    let server = Server::start().await;
    let mut a = Computer::new(&server, "maya");
    a.put("docs/note.md", "base");
    a.put("same.md", "base");
    a.sync().await;
    let id = server.id("docs/note.md");
    server.put("docs/note.md", "theirs");
    server.put("same.md", "agreed");
    server.put("docs/new.md", "their new");
    a.put("docs/note.md", "mine");
    a.put("same.md", "agreed");
    a.put("docs/new.md", "my new");
    a.sync().await;
    let all = same(&server, &mut [&mut a]).await;
    assert_eq!((all["docs/note.md"].as_str(), all["docs/new.md"].as_str(), all["same.md"].as_str(), all.len()), ("theirs", "their new", "agreed", 6));
    assert_eq!(server.id("docs/note.md"), id);
    let copies = a.conflicts();
    assert_eq!(copies.len(), 2);
    for (path, text) in copies.iter().map(|c| (c, if c.contains("note") { "mine" } else { "my new" })) {
        assert!(path.starts_with("docs/n") && path.contains(" (conflict, maya 20") && path.ends_with(").md"), "{path}");
        assert_eq!(all[path], text);
    }
}

#[tokio::test]
async fn work_that_goes_on_during_a_download_is_kept() {
    let server = Server::start().await;
    let mut a = Computer::new(&server, "maya");
    a.put("note.md", "base");
    a.sync().await;
    server.put("note.md", "theirs");
    server.put("new.md", "their new");
    let (note, new) = (a.at("note.md"), a.at("new.md"));
    server.with(|c| c.meanwhile = Some(Box::new(move || { fs::write(note, "mine").unwrap(); fs::write(new, "my new").unwrap(); })));
    a.sync().await;
    let all = same(&server, &mut [&mut a]).await;
    assert_eq!((all["note.md"].as_str(), all["new.md"].as_str(), all.len()), ("theirs", "their new", 4));
    let copies: HashSet<&str> = a.conflicts().iter().map(|c| all[c].as_str()).collect();
    assert_eq!(copies, HashSet::from(["mine", "my new"]));
}

#[tokio::test]
async fn an_edit_wins_over_a_deletion() {
    let server = Server::start().await;
    let mut a = Computer::new(&server, "maya");
    for p in ["here.md", "there.md", "both.md", "docs/kept.md", "docs/gone.md", "old/x.md", "old/y.md"] {
        a.put(p, p);
    }
    a.sync().await;
    // Edited in the cloud and deleted here, also with the folder around it.
    server.put("here.md", "edited there");
    a.rm("here.md");
    server.put("old/x.md", "edited there too");
    a.rm("old");
    // Edited here and deleted in the cloud, also with the folder around it.
    a.put("there.md", "edited here");
    server.rm("there.md");
    a.put("docs/kept.md", "edited here too");
    server.rm("docs");
    server.rm("both.md");
    a.rm("both.md");
    // Also by a run that was only meant to send.
    a.run(false, true, Duration::ZERO).await.unwrap();
    assert_eq!(same(&server, &mut [&mut a]).await, tree([("here.md", "edited there"), ("there.md", "edited here"), ("docs/", ""), ("docs/kept.md", "edited here too"), ("old/", ""), ("old/x.md", "edited there too")]));
    assert_eq!(a.trash(), tree([("0 gone.md", "docs/gone.md")]));
    assert!(a.conflicts().is_empty());
}

#[tokio::test]
async fn a_folder_goes_to_the_trash_as_one() {
    let server = Server::start().await;
    let mut a = Computer::new(&server, "maya");
    a.put("docs/a.md", "a");
    a.put("docs/deep/b.md", "b");
    a.sync().await;
    fs::write(a.at("docs/.DS_Store"), "x").unwrap();
    server.rm("docs");
    a.sync().await;
    assert_eq!(a.trash(), tree([("0 docs/", ""), ("0 docs/.DS_Store", "x"), ("0 docs/a.md", "a"), ("0 docs/deep/", ""), ("0 docs/deep/b.md", "b")]));
    assert!(same(&server, &mut [&mut a]).await.is_empty());
}

#[tokio::test]
async fn an_edit_at_the_moment_of_a_deletion_comes_back() {
    let server = Server::start().await;
    let mut a = Computer::new(&server, "maya");
    a.put("note.md", "1");
    a.sync().await;
    a.rm("note.md");
    server.with(|c| c.late = Some("2"));
    a.sync().await;
    assert_eq!(same(&server, &mut [&mut a]).await, tree([("note.md", "2")]));
}

#[tokio::test]
async fn a_lost_answer_does_nothing_twice() {
    let server = Server::start().await;
    let mut a = Computer::new(&server, "maya");
    a.put("note.md", "1");
    a.put("docs/x.md", "x");
    for lost in ["POST", "POST", "POST"] {
        server.fault(lost, None);
        assert!(matches!(a.try_sync().await, Err(Stop::Cloud(Failure::Offline))));
    }
    // The file that arrived unnoticed goes on being edited.
    a.put("note.md", "2");
    a.sync().await;
    assert_eq!(same(&server, &mut [&mut a]).await, tree([("note.md", "2"), ("docs/", ""), ("docs/x.md", "x")]));

    server.fault("PUT", None);
    a.put("note.md", "3");
    assert!(a.try_sync().await.is_err());
    a.put("note.md", "4");
    a.restart();
    // Even a run that would only have sent something asks first.
    a.run(false, true, Duration::ZERO).await.unwrap();
    assert_eq!(server.tree()["note.md"], "4");
    for (lost, change) in [("PATCH", "rename"), ("DELETE", "delete")] {
        server.fault(lost, None);
        if change == "rename" { a.mv("note.md", "other.md") } else { a.rm("docs") }
        assert!(a.try_sync().await.is_err());
        a.sync().await;
    }
    assert_eq!(same(&server, &mut [&mut a]).await, tree([("other.md", "4")]));
    assert!(a.conflicts().is_empty() && a.trash().is_empty());
}

#[tokio::test]
async fn works_offline_and_catches_up() {
    let server = Server::start().await;
    let mut a = Computer::new(&server, "maya");
    a.put("a.md", "a");
    a.sync().await;
    server.with(|c| c.offline = true);
    a.put("b.md", "b");
    a.mv("a.md", "c.md");
    assert!(matches!(a.try_sync().await, Err(Stop::Cloud(Failure::Offline))));
    a.restart();
    server.with(|c| c.offline = false);
    server.put("d.md", "d");
    a.sync().await;
    assert_eq!(same(&server, &mut [&mut a]).await, tree([("b.md", "b"), ("c.md", "a"), ("d.md", "d")]));
}

#[tokio::test]
async fn an_interrupted_run_goes_on() {
    let server = Server::start().await;
    let mut a = Computer::new(&server, "maya");
    for i in 0..6 {
        server.put(&format!("there {i}.md"), &format!("t{i}"));
        a.put(&format!("here {i}.md"), &format!("h{i}"));
    }
    // Ended at every request in turn, by the network or by dropping the run, and started from what was stored.
    for i in 0..40 {
        if i % 2 == 0 {
            server.fault("", if i % 4 == 0 { None } else { Some("unavailable") });
            let _ = a.try_sync().await;
        } else {
            let _ = tokio::time::timeout(Duration::from_millis(i / 4), a.try_sync()).await;
        }
        a.restart();
    }
    server.with(|c| c.faults.clear());
    a.sync().await;
    assert_eq!(same(&server, &mut [&mut a]).await.len(), 12);
    assert!(a.conflicts().is_empty() && a.trash().is_empty());
}

#[tokio::test]
async fn many_missing_files_are_no_wish_to_delete() {
    let server = Server::start().await;
    let mut a = Computer::new(&server, "maya");
    for i in 0..20 {
        a.put(&format!("docs/{i}.md"), &format!("{i}"));
    }
    a.sync().await;
    server.writes();
    a.rm("docs");
    server.put("new.md", "n");
    let Err(Stop::Here(why)) = a.try_sync().await else { panic!("it has to stop") };
    assert!(why.contains("20 of 20 files are gone"), "{why}");
    assert!(server.writes().is_empty() && !a.at("new.md").exists());
    // Switching it off and on brings them back.
    a.folder.fresh = true;
    a.restart();
    a.sync().await;
    assert_eq!(same(&server, &mut [&mut a]).await.len(), 22);
    // A few are a wish.
    for i in 0..9 {
        a.rm(&format!("docs/{i}.md"));
    }
    a.sync().await;
    assert_eq!(same(&server, &mut [&mut a]).await.len(), 13);
}

#[tokio::test]
async fn a_missing_folder_stops_the_sync_and_a_renamed_one_is_found() {
    let server = Server::start().await;
    let mut a = Computer::new(&server, "maya");
    a.put("a.md", "a");
    a.sync().await;
    let (library, elsewhere) = (a.library(), a.dir.path().join("elsewhere"));
    // Its new place is found by the hidden file, whatever its name.
    fs::create_dir(library.join("Work")).unwrap();
    fs::rename(library.join("Team"), library.join("Work/Our team")).unwrap();
    fs::write(library.join("Work/Our team/b.md"), "b").unwrap();
    a.sync().await;
    assert_eq!((a.folder.path.as_str(), server.tree()), ("Work/Our team", tree([("a.md", "a"), ("b.md", "b")])));

    fs::rename(library.join("Work/Our team"), &elsewhere).unwrap();
    server.writes();
    let gone = |r: Result<Outcome, Stop>| matches!(r, Err(Stop::Here(why)) if why.contains("“Our team” is not in your library"));
    assert!(gone(a.try_sync().await));
    // An empty folder in its place is not the same folder.
    fs::create_dir(library.join("Work/Our team")).unwrap();
    assert!(gone(a.try_sync().await));
    assert!(server.writes().is_empty() && fs::read_dir(library.join("Work/Our team")).unwrap().next().is_none());
    fs::remove_dir(library.join("Work/Our team")).unwrap();
    fs::rename(&elsewhere, library.join("Team")).unwrap();
    a.sync().await;
    same(&server, &mut [&mut a]).await;
}

#[tokio::test]
async fn hostile_names_stay_outside() {
    let server = Server::start().await;
    let mut a = Computer::new(&server, "maya");
    a.put("docs/ok.md", "ok");
    a.sync().await;
    let (docs, ok) = (server.id("docs"), server.id("docs/ok.md"));
    fs::write(a.dir.path().join("library/secret.md"), "secret").unwrap();
    server.with(|c| {
        for name in ["../secret.md", "..", ".", "", "/etc/x.md", "a/../../x.md", "a\\b.md", "C:x.md", ".hidden.md", ".openpleat-sync", "nul.md", "x.md\0", "node_modules"] {
            let id = c.create(WS, None, "plain.md", Some(b"evil")).unwrap().id;
            c.files.get_mut(&id).unwrap().0.name = name.into();
        }
        // A folder in itself, one in a file, and one whose parent does not exist.
        for parent in ["loop", "file", "nowhere"] {
            let id = c.create(WS, None, parent, None).unwrap().id;
            let to = match parent { "loop" => id.clone(), "file" => ok.clone(), _ => "nowhere".into() };
            c.files.get_mut(&id).unwrap().0.parent = Some(to);
        }
        // An old name that turns bad.
        let seq = c.raise();
        let file = &mut c.files.get_mut(&docs).unwrap().0;
        (file.name, file.seq) = ("../../out".into(), seq);
    });
    let out = tokio::time::timeout(Duration::from_secs(20), a.try_sync()).await.expect("no endless loop").unwrap();
    assert_eq!(out.notes.len(), 14, "{:?}", out.notes);
    assert_eq!(a.tree(), tree([("docs/", ""), ("docs/ok.md", "ok")]));
    assert_eq!(list(a.dir.path()).keys().filter(|k| !k.starts_with("library/Team")).cloned().collect::<Vec<_>>(), ["library/", "library/secret.md", "trash/"]);
    // Asked again, it does not download or complain anew.
    assert_eq!(a.try_sync().await.unwrap().notes.len(), 14);
}

#[cfg(unix)]
#[tokio::test]
async fn links_are_left_alone() {
    use std::os::unix::fs::symlink;
    let server = Server::start().await;
    let mut a = Computer::new(&server, "maya");
    a.put("docs/x.md", "x");
    a.put("y.md", "y");
    a.sync().await;
    let outside = a.dir.path().join("outside");
    fs::rename(a.at("docs"), &outside).unwrap();
    symlink(&outside, a.at("docs")).unwrap();
    symlink(a.at("y.md"), a.at("link.md")).unwrap();
    server.put("docs/x.md", "changed");
    server.put("docs/new.md", "new");
    server.put("link.md", "mine");
    server.writes();
    let out = a.try_sync().await.unwrap();
    assert!(out.notes.iter().any(|n| n.contains("“x.md” is not updated")), "{:?}", out.notes);
    // Neither followed nor taken for a deletion.
    assert_eq!(list(&outside), tree([("x.md", "x")]));
    assert!(server.writes().is_empty() && a.at("link.md").is_symlink());
    assert_eq!(server.tree().len(), 5);
}

#[tokio::test]
async fn a_viewer_only_downloads() {
    let server = Server::start().await;
    server.put("a.md", "a");
    server.put("b.md", "b");
    let mut v = Computer::new(&server, "vic");
    v.sync().await;
    assert_eq!(v.tree(), server.tree());
    v.put("a.md", "scribbled");
    v.put("own.md", "own");
    v.rm("b.md");
    let out = v.try_sync().await.unwrap();
    assert!(out.notes.is_empty() && out.hint.as_ref().unwrap().contains("(3 items)"), "{:?}", out.hint);
    assert_eq!(v.tree(), tree([("a.md", "scribbled"), ("own.md", "own")]));
    // What is new in the cloud still comes, and nothing of the viewer is lost.
    server.put("a.md", "a2");
    server.put("b.md", "b2");
    v.sync().await;
    assert_eq!((v.tree()["a.md"].as_str(), v.tree()["b.md"].as_str(), v.tree().len()), ("a2", "b2", 4));
    assert_eq!(v.tree()[&v.conflicts()[0]], "scribbled");
    assert!(server.writes().is_empty());
}

#[tokio::test]
async fn refused_files_are_named_and_not_tried_all_the_time() {
    let server = Server::start().await;
    let mut a = Computer::new(&server, "maya");
    a.put("what?.md", "?");
    a.put("fine.md", "fine");
    fs::File::create(a.at("big.md")).unwrap().set_len(client::MAX_DOCUMENT + 1).unwrap();
    server.fault("POST", Some("bad-request"));
    for round in 0..2 {
        let notes = a.sync().await;
        assert_eq!(notes.len(), 3, "{notes:?}");
        assert!(notes.iter().any(|n| n.contains("“big.md” is too large")));
        assert_eq!(server.writes().len(), if round == 0 { 1 } else { 0 });
    }
    // Asked by the person, or changed, it is tried again.
    a.folder.retry();
    a.mv("what?.md", "what.md");
    assert_eq!(a.sync().await.len(), 1);
    assert_eq!(server.tree(), tree([("fine.md", "fine"), ("what.md", "?")]));
}

#[tokio::test]
async fn a_file_is_sent_when_it_rests() {
    let server = Server::start().await;
    let mut a = Computer::new(&server, "maya");
    let quiet = Duration::from_millis(400);
    a.put("draw.board", "1");
    assert_eq!(a.run(true, true, quiet).await.unwrap().wait, Some(quiet));
    tokio::time::sleep(Duration::from_millis(250)).await;
    a.put("draw.board", "2");
    tokio::time::sleep(Duration::from_millis(250)).await;
    assert!(a.run(false, true, quiet).await.unwrap().wait.is_some() && server.tree().is_empty());
    tokio::time::sleep(quiet).await;
    assert_eq!(a.run(false, true, quiet).await.unwrap().wait, None);
    assert_eq!(server.tree(), tree([("draw.board", "2")]));
    // Programs that delete a file and write it again do not delete it for the others.
    let id = server.id("draw.board");
    a.rm("draw.board");
    assert!(a.run(true, true, quiet).await.unwrap().wait.is_some());
    a.put("draw.board", "3");
    tokio::time::sleep(quiet).await;
    a.run(true, true, quiet).await.unwrap();
    assert_eq!((server.id("draw.board"), server.tree()), (id, tree([("draw.board", "3")])));
}

#[tokio::test]
async fn takes_what_a_room_made_of_it() {
    let server = Server::start().await;
    let mut a = Computer::new(&server, "maya");
    a.put("open.md", "text");
    a.sync().await;
    server.with(|c| c.room = Some((c.id("open.md"), " and theirs".into())));
    a.put("open.md", "text, longer");
    a.sync().await;
    assert_eq!(same(&server, &mut [&mut a]).await, tree([("open.md", "text, longer and theirs")]));
    assert!(a.conflicts().is_empty());
}

#[tokio::test]
async fn other_endings_and_spellings() {
    let server = Server::start().await;
    let (mut a, mut b) = (Computer::new(&server, "maya"), Computer::new(&server, "ben"));
    // Decomposed, as some programs on macOS write it.
    a.put("cafe\u{301}.md", "c");
    a.put("notes.md", "n");
    a.sync().await;
    b.sync().await;
    assert_eq!(server.tree(), tree([("caf\u{e9}.md", "c"), ("notes.md", "n")]));
    server.writes();
    a.sync().await;
    assert!(server.writes().is_empty());
    // The cloud does not turn a document into something else, so this is a new file.
    a.mv("notes.md", "notes.txt");
    a.sync().await;
    b.sync().await;
    assert_eq!(server.tree(), tree([("caf\u{e9}.md", "c"), ("notes.txt", "n")]));
    // A file that became a folder.
    b.rm("notes.txt");
    b.put("notes.txt/in.md", "i");
    b.sync().await;
    a.sync().await;
    assert_eq!(a.tree()["notes.txt/in.md"], "i");
}

/// Two computers and the browser do whatever they like, with a bad connection. In the end all have the same, and
/// nothing that nobody threw away is gone.
#[tokio::test]
async fn any_order_of_changes_ends_the_same_everywhere() {
    for seed in 0..60u64 {
        let mut random = seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) | 1;
        let mut pick = move |n: usize| { random ^= random << 13; random ^= random >> 7; random ^= random << 17; (random >> 20) as usize % n };
        let server = Server::start().await;
        let mut computers = [Computer::new(&server, "maya"), Computer::new(&server, "ben")];
        let (mut made, mut dropped, mut log) = (HashSet::new(), HashSet::new(), vec![]);
        for step in 0..40 {
            let who = pick(2);
            let c = &mut computers[who];
            let all = c.tree();
            let paths: Vec<&String> = all.keys().collect();
            let folders: Vec<String> = paths.iter().filter(|p| p.ends_with('/')).map(|p| p.to_string()).chain(["".into()]).collect();
            let into = folders[pick(folders.len())].clone();
            let any = (!paths.is_empty()).then(|| paths[pick(paths.len())].trim_end_matches('/').to_string());
            let mut forget = |path: &str| all.iter().filter(|(k, _)| *k == path || k.starts_with(&format!("{path}/"))).for_each(|(_, v)| { dropped.insert(v.clone()); });
            match (pick(12), any) {
                (0..=2, _) | (_, None) => {
                    let path = format!("{into}{}.md", ["a", "b", "c", "d"][pick(4)]);
                    if c.at(&path).is_dir() { continue }
                    forget(&path);
                    log.push(format!("{step}: {who} writes {path}"));
                    made.insert(format!("text {step}"));
                    c.put(&path, &format!("text {step}"));
                }
                (3, _) => { log.push(format!("{step}: {who} makes {into}f{}", pick(3))); let _ = fs::create_dir(c.at(&format!("{into}f{}", pick(3)))); }
                (4 | 5, Some(path)) => {
                    let to = format!("{into}{}", files::file_name(Path::new(&path)));
                    if !c.at(&to).exists() && fs::rename(c.at(&path), c.at(&to)).is_ok() { log.push(format!("{step}: {who} moves {path} to {to}")); }
                }
                (6, Some(path)) => {
                    log.push(format!("{step}: {who} deletes {path}"));
                    forget(&path);
                    c.rm(&path);
                }
                (7, _) => server.with(|s| {
                    let there: Vec<String> = s.tree(WS).into_keys().filter(|p| !p.ends_with('/')).collect();
                    if there.is_empty() { return }
                    let path = &there[pick(there.len())];
                    let id = s.id(path);
                    if pick(3) == 0 { s.delete(&id); log.push(format!("{step}: the cloud deletes {path}")); } else { s.write(&id, format!("text {step}").as_bytes()); log.push(format!("{step}: the cloud writes {path}")); }
                }),
                (8, _) => {
                    server.fault(["POST", "PUT", "PATCH", "DELETE", "GET"][pick(5)], if pick(2) == 0 { None } else { Some("unavailable") });
                    log.push(format!("{step}: {who} syncs badly: {:?}", c.try_sync().await.map(|o| o.notes)));
                    server.with(|s| s.faults.clear());
                    c.restart();
                }
                _ => log.push(format!("{step}: {who} syncs: {:?}", c.try_sync().await.map(|o| o.notes))),
            }
        }
        for c in [0, 1, 0, 1, 0] {
            computers[c].try_sync().await.unwrap_or_else(|e| panic!("seed {seed}: {e:?}\n{}", log.join("\n")));
        }
        let story = || format!("seed {seed}\n{}", log.join("\n"));
        server.writes();
        for c in &mut computers {
            assert_eq!(c.sync().await, Vec::<String>::new(), "{}", story());
            assert_eq!(c.tree(), server.tree(), "{}", story());
        }
        assert_eq!(server.writes(), Vec::<String>::new(), "{}", story());
        let kept: HashSet<String> = computers.iter().flat_map(|c| c.trash().into_values()).chain(server.with(|s| s.history.clone())).collect();
        let lost: Vec<_> = made.difference(&dropped).filter(|t| !kept.contains(*t)).collect();
        assert!(lost.is_empty(), "lost {lost:?} {}", story());
    }
}

// ---- The account and the runs around it

struct Desk {
    dir: tempfile::TempDir,
    core: Arc<Core>,
    opened: Arc<Mutex<Vec<String>>>,
    told: Arc<Mutex<Vec<Status>>>,
}

fn desk(server: &Server, dir: tempfile::TempDir) -> Desk {
    let (opened, told) = (Arc::new(Mutex::new(vec![])), Arc::new(Mutex::new(vec![])));
    let (o, t, library, data, trash) = (opened.clone(), told.clone(), dir.path().join("library"), dir.path().join("data"), dir.path().join("trash"));
    fs::create_dir_all(&library).unwrap();
    fs::create_dir_all(&trash).unwrap();
    let library = files::resolve(&library);
    let host = Host {
        data: data.clone(),
        library: Box::new(move || if library.is_dir() { Ok(library.clone()) } else { Err("The library can’t be found.".into()) }),
        trash: Box::new(move |p| fs::rename(p, trash.join(files::file_name(p))).map_err(|e| e.to_string())),
        show: Box::new(move |s| t.lock().unwrap().push(s.clone())),
        touched: Box::new(|_| ()),
        browse: Box::new(move |l| o.lock().unwrap().push(l.into())),
        visible: Box::new(|| true),
    };
    let mut core = Arc::into_inner(Core::new(host, Ok(server.url()), Place::File(data.join("session")))).unwrap();
    (core.quiet, core.second) = (Duration::from_millis(50), Duration::from_millis(20));
    let core = Arc::new(core);
    tokio::spawn(core.clone().live());
    Desk { dir, core, opened, told }
}

impl Desk {
    fn new(server: &Server) -> Desk {
        desk(server, tempfile::tempdir().unwrap())
    }
    async fn until(&self, what: &str, check: impl Fn(&Status) -> bool) -> Status {
        for _ in 0..500 {
            let status = self.core.status();
            if check(&status) {
                return status;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        panic!("waited for {what}, found {:?}", self.core.status());
    }
    async fn sign_in(&self, server: &Server, person: &str) -> Status {
        server.with(|c| {
            c.tokens.insert(format!("{person}-token"), person.into());
            c.device = [json!("authorization_pending"), json!({ "access_token": format!("{person}-token"), "token_type": "Bearer", "expires_in": 5, "scope": "" })].into();
        });
        assert_eq!(self.core.sign_in().await.unwrap().state, "signing-in");
        self.until("the sign-in", |s| s.user.as_ref().is_some_and(|u| u.id == person)).await
    }
    fn library(&self) -> Tree {
        list(&self.dir.path().join("library"))
    }
}

#[tokio::test]
async fn signs_in_syncs_and_signs_out() {
    let server = Server::start().await;
    server.put("a.md", "a");
    let d = Desk::new(&server);
    let status = d.sign_in(&server, "maya").await;
    assert_eq!(d.opened.lock().unwrap().as_slice(), [format!("{}device?user_code=ABCD2345", server.url())]);
    assert_eq!(serde_json::to_value(&status).unwrap()["workspaces"], json!([{ "id": "team", "name": "Team", "role": "owner", "synced": false, "folder": null }]));
    assert!(d.library().is_empty());

    let status = d.core.set_workspace(WS, true).await.unwrap();
    assert!(status.workspaces[0].synced && status.workspaces[0].folder.as_ref().unwrap().ends_with("library/Team"));
    d.until("the first sync", |s| s.last_synced.is_some() && s.state == "idle").await;
    assert_eq!(d.library(), tree([("Team/", ""), ("Team/a.md", "a")]));
    // The watcher notices a change by itself.
    fs::write(d.dir.path().join("library/Team/b.md"), "b").unwrap();
    for _ in 0..300 {
        if server.tree().contains_key("b.md") { break }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!(server.tree()["b.md"], "b");
    // The token is only in its own place.
    let data = d.dir.path().join("data");
    assert!(fs::read_to_string(data.join("session")).unwrap().contains("maya-token"));
    let others: String = list(&data).into_iter().filter(|(k, _)| k != "session").map(|(_, v)| v).collect();
    assert!(others.contains("maya") && !others.contains("maya-token") && !format!("{:?}", d.told.lock().unwrap()).contains("maya-token"));

    let status = d.core.sign_out().await;
    assert_eq!((status.state, status.user, status.workspaces.len()), ("signed-out", None, 0));
    assert!(!data.join("session").exists() && !server.with(|c| c.tokens.contains_key("maya-token")));
    assert_eq!(d.library().len(), 3);
    assert!(d.core.set_workspace(WS, true).await.is_err());
}

#[tokio::test]
async fn an_ended_session_goes_on_after_signing_in_again() {
    let server = Server::start().await;
    server.put("a.md", "a");
    let d = Desk::new(&server);
    d.sign_in(&server, "maya").await;
    d.core.set_workspace(WS, true).await.unwrap();
    d.until("the first sync", |s| s.last_synced.is_some()).await;
    server.with(|c| c.tokens.clear());
    d.core.now().await;
    let status = d.until("the end of the session", |s| s.state == "signed-out").await;
    assert!(status.error.unwrap().starts_with("Your sign-in has ended.") && !d.dir.path().join("data/session").exists());

    let file = d.dir.path().join("library/Team/a.md");
    fs::write(&file, "a edited meanwhile").unwrap();
    server.writes();
    // Somebody else on this computer: nothing of the first person moves.
    d.sign_in(&server, "ben").await;
    let status = d.until("the first run", |s| s.state == "idle").await;
    assert!(!status.workspaces[0].synced && status.workspaces[0].folder.is_none());
    d.core.set_workspace(WS, true).await.unwrap();
    d.until("the sync of the other person", |s| s.last_synced.is_some()).await;
    assert_eq!(d.library(), tree([("Team/", ""), ("Team/a.md", "a edited meanwhile"), ("Team 2/", ""), ("Team 2/a.md", "a")]));
    assert!(server.writes().is_empty());
    d.core.sign_out().await;

    let status = d.sign_in(&server, "maya").await;
    assert!(status.workspaces[0].synced);
    d.until("the sync of the first person", |s| s.last_synced.is_some()).await;
    assert_eq!(server.tree(), tree([("a.md", "a edited meanwhile")]));
}

#[tokio::test]
async fn starts_again_with_what_was_kept() {
    let server = Server::start().await;
    server.put("a.md", "a");
    let d = Desk::new(&server);
    d.sign_in(&server, "maya").await;
    d.core.set_workspace(WS, true).await.unwrap();
    d.until("the first sync", |s| s.last_synced.is_some()).await;
    let Desk { dir, core, .. } = d;
    // The old copy of the app is not there any more.
    drop(core.take().await);
    let copy = tempfile::tempdir().unwrap();
    fs::rename(dir.path().join("library"), copy.path().join("library")).unwrap();
    fs::rename(dir.path().join("data"), copy.path().join("data")).unwrap();

    server.with(|c| c.offline = true);
    let d = desk(&server, copy);
    let status = d.until("the start without a connection", |s| s.state == "offline").await;
    assert!(status.workspaces[0].synced && status.workspaces[0].folder.is_some() && status.user.is_some());
    server.with(|c| c.offline = false);
    server.put("a.md", "a2");
    d.core.now().await;
    d.until("the connection", |s| s.state == "idle").await;
    assert_eq!(d.library()["Team/a.md"], "a2");

    // Taken out of the workspace: the folder stays and is not synced any more.
    server.with(|c| c.roles.remove(&("maya".to_owned(), WS.to_owned())));
    d.core.now().await;
    let status = d.until("the message", |s| s.state == "error").await;
    assert!(status.error.unwrap().starts_with("“Team” is not synced any more.") && status.workspaces.is_empty());
    assert_eq!(d.library().len(), 2);
}

#[tokio::test]
async fn switching_off_and_on_never_deletes() {
    let server = Server::start().await;
    for i in 0..12 {
        server.put(&format!("{i}.md"), &i.to_string());
    }
    let d = Desk::new(&server);
    d.sign_in(&server, "maya").await;
    d.core.set_workspace(WS, true).await.unwrap();
    d.until("the first sync", |s| s.last_synced.is_some()).await;
    let team = d.dir.path().join("library/Team");
    let status = d.core.set_workspace(WS, false).await.unwrap();
    assert!(!status.workspaces[0].synced && status.workspaces[0].folder.is_some());
    for i in 0..12 {
        fs::remove_file(team.join(format!("{i}.md"))).unwrap();
    }
    fs::write(team.join("new.md"), "new").unwrap();
    d.core.set_workspace(WS, true).await.unwrap();
    for _ in 0..300 {
        if server.tree().len() == 13 && d.library().len() == 14 { break }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert_eq!((server.tree().len(), d.library().len()), (13, 14));
}

#[tokio::test]
async fn the_browser_only_opens_pages_of_the_server() {
    let server = Server::start().await;
    let d = Desk::new(&server);
    for link in ["https://evil.example/device", "http://127.0.0.1:1/device", "javascript:alert(1)", "file:///etc/passwd", "x"] {
        server.with(|c| c.link = Some(link.into()));
        assert!(d.core.sign_in().await.unwrap_err().contains("not opened"), "{link}");
    }
    assert!(d.opened.lock().unwrap().is_empty());
    assert_eq!(d.core.status().state, "signed-out");
    server.with(|c| c.offline = true);
    assert!(d.core.sign_in().await.unwrap_err().contains("can’t be reached"));
}

#[tokio::test]
async fn the_answer_of_the_browser_is_waited_for() {
    let server = Server::start().await;
    let d = Desk::new(&server);
    for (code, words) in [("access_denied", "refused"), ("expired_token", "expired"), ("invalid_grant", "no longer valid")] {
        server.with(|c| c.device = [json!("authorization_pending"), json!(code)].into());
        d.core.sign_in().await.unwrap();
        let status = d.until(code, |s| s.state == "signed-out" && s.error.is_some()).await;
        assert!(status.error.as_ref().unwrap().contains(words) && status.code.is_none(), "{status:?}");
    }
    // Never answered: the code lasts 60 of the short seconds.
    d.core.sign_in().await.unwrap();
    d.until("the end of the code", |s| s.state == "signed-out").await;

    server.with(|c| { c.polled.clear(); c.device = [json!("authorization_pending"), json!("slow_down"), json!("authorization_pending")].into() });
    let status = d.core.sign_in().await.unwrap();
    assert_eq!((status.code.as_deref(), status.link.is_some()), (Some("ABCD2345"), true));
    // Asking again opens the page again and does not begin anew.
    d.core.sign_in().await.unwrap();
    let opened = d.opened.lock().unwrap().clone();
    assert_eq!(opened[opened.len() - 1], opened[opened.len() - 2]);
    while server.with(|c| c.polled.len()) < 4 {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    let at = server.with(|c| c.polled.clone());
    assert!(at[2] - at[1] >= Duration::from_millis(6 * 20), "one second became six");

    assert_eq!(d.core.cancel().await.state, "signed-out");
    let before = server.with(|c| c.polled.len());
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(server.with(|c| c.polled.len()), before);
}
