use super::config::Config;
use super::http::{bind, Server};
use super::hub::tests::hub;
use super::hub::Hub;
use super::oauth::tests::{challenge, sign_in, VERIFIER};
use super::oauth::{now, Approval, Auth};
use super::*;
use reqwest::{header::HeaderMap, Client, RequestBuilder};
use serde_json::json;
use std::sync::Mutex;

/// The server on a free port, with a page that echoes and a user who answers through `asked`.
struct Fixture {
    dir: tempfile::TempDir,
    auth: Arc<Auth>,
    hub: Arc<Hub>,
    asked: Arc<Mutex<Vec<Approval>>>,
    server: Option<Server>,
    http: Client,
    /// From a real sign-in; there is no other way in.
    access: String,
    refresh: String,
}

impl Fixture {
    async fn new() -> Fixture {
        let dir = tempfile::tempdir().unwrap();
        // Port 0 cannot be saved, so a free port is found first.
        let port = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
        Config { enabled: true, port, ..Config::default() }.save(dir.path()).unwrap();
        let asked = Arc::new(Mutex::new(vec![]));
        let seen = asked.clone();
        let auth = Arc::new(Auth::new(dir.path().to_path_buf(), move |a| { seen.lock().unwrap().push(a); Ok(()) }, || ()));
        let tokens = sign_in(&auth, now());
        asked.lock().unwrap().clear();
        let token = |name: &str| tokens[name].as_str().unwrap().to_owned();
        let (hub, _) = hub(|call| match call.name.as_str() {
            "echo" => Some(Ok(json!(call.args))),
            "get_design_guide" => Some(Ok(json!(format!("# Guide of {}", call.args["topic"].as_str().unwrap())))),
            _ => None,
        });
        let server = Some(Server::start(bind(port).unwrap(), hub.clone(), auth.clone()));
        let http = Client::builder().no_proxy().redirect(reqwest::redirect::Policy::none()).build().unwrap();
        Fixture { dir, auth, hub, asked, server, http, access: token("access_token"), refresh: token("refresh_token") }
    }
    fn url(&self, path: &str) -> String {
        format!("{}{path}", self.auth.origin())
    }
    fn rpc(&self, method: &str, params: Value) -> RequestBuilder {
        self.http.post(self.url("/mcp")).header("accept", "application/json, text/event-stream").json(&json!({ "jsonrpc": "2.0", "id": 7, "method": method, "params": params }))
    }
    async fn call(&self, method: &str, params: Value) -> Value {
        self.rpc(method, params).bearer_auth(&self.access).send().await.unwrap().json().await.unwrap()
    }
}

async fn status_of(request: RequestBuilder) -> (u16, HeaderMap, String) {
    let reply = request.send().await.unwrap();
    (reply.status().as_u16(), reply.headers().clone(), reply.text().await.unwrap())
}

#[tokio::test]
async fn serves_the_tools_of_the_page() {
    let f = Fixture::new().await;
    let tools = f.call("tools/list", json!({})).await["result"]["tools"].clone();
    assert_eq!((tools[0]["name"].as_str(), &tools[0]["annotations"]["readOnlyHint"], &tools[1]["annotations"]["readOnlyHint"]), (Some("echo"), &json!(true), &json!(false)));
    let calls = (0..30).map(|n| f.call("tools/call", json!({ "name": "echo", "arguments": { "n": n } })));
    for (n, reply) in futures::future::join_all(calls).await.into_iter().enumerate() {
        assert_eq!(reply["result"]["content"][0]["text"], format!("{{\"n\":{n}}}"));
    }
    assert_eq!(f.call("tools/call", json!({ "name": "nope" })).await["error"]["code"], -32602);
    let slow = f.call("tools/call", json!({ "name": "hang" })).await;
    assert_eq!(slow["result"]["isError"], true);
}

/// The prompt and the skill have no text of their own: both pass on what the page's guide says now.
#[tokio::test]
async fn teaches_how_to_design_a_board() {
    let f = Fixture::new().await;
    let hello = f.call("initialize", json!({ "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": { "name": "test", "version": "1" } })).await["result"].clone();
    let instructions = hello["instructions"].as_str().unwrap();
    assert!(instructions.contains(APP) && instructions.contains("get_design_guide") && !instructions.contains('{'));
    assert!(instructions.chars().count() < 1800, "{}", instructions.chars().count());
    assert!(["tools", "prompts", "resources"].iter().all(|k| hello["capabilities"][k].is_object()));

    let prompts = f.call("prompts/list", json!({})).await["result"]["prompts"].clone();
    assert_eq!((prompts.as_array().unwrap().len(), &prompts[0]["name"], &prompts[0]["arguments"][0]["required"]), (1, &json!("design_board"), &json!(false)));
    let ask = |arguments: Value| f.call("prompts/get", json!({ "name": "design_board", "arguments": arguments }));
    let text = |reply: Value| reply["result"]["messages"][0]["content"]["text"].as_str().unwrap().to_owned();
    // Before the page has the guide, the client hears so.
    assert!(ask(json!({})).await["error"]["message"].as_str().unwrap().contains("get_design_guide"));
    f.hub.register(super::hub::tests::specs(json!([{ "name": "get_design_guide", "description": "", "inputSchema": { "type": "object" }, "readOnly": true }])));
    let wish = text(ask(json!({ "request": " A sign-up flow " })).await);
    assert!(wish.starts_with("# Guide of all") && wish.ends_with("\n\nA sign-up flow"), "{wish}");
    assert!(text(ask(json!({})).await).contains("what I ask you"));
    assert_eq!(f.call("prompts/get", json!({ "name": "nope" })).await["error"]["code"], -32602);

    let uri = "skill://design-board/SKILL.md";
    let skills = f.call("skills/list", json!({})).await["result"]["skills"].clone();
    assert_eq!((&skills[0]["uri"], &skills[0]["frontmatter"]["name"]), (&json!(uri), &json!("design-board")));
    assert_eq!(f.call("skills/get", json!({ "uri": uri })).await["result"]["skill"], skills[0]);
    assert_eq!(f.call("resources/list", json!({})).await["result"]["resources"][0]["uri"], uri);
    let file = f.call("resources/read", json!({ "uri": uri })).await["result"]["contents"][0].clone();
    let body = file["text"].as_str().unwrap();
    assert!(file["mimeType"] == "text/markdown" && body.starts_with("---\nname: design-board\ndescription: ") && body.ends_with("---\n\n# Guide of all"), "{body}");
    assert!(f.call("resources/read", json!({ "uri": "skill://other/SKILL.md" })).await["error"].is_object());
}

#[tokio::test]
async fn a_client_that_leaves_cancels_its_call() {
    let f = Fixture::new().await;
    let request = f.rpc("tools/call", json!({ "name": "hang" })).bearer_auth(&f.access);
    let _ = tokio::time::timeout(Duration::from_millis(100), request.send()).await;
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(!f.hub.busy());
}

/// There is no static token, header or address that gets around the sign-in.
#[tokio::test]
async fn every_request_needs_an_access_token() {
    let f = Fixture::new().await;
    let metadata = f.url("/.well-known/oauth-protected-resource/mcp");
    let refused = |request: RequestBuilder| {
        let expected = format!(r#"resource_metadata="{metadata}""#);
        async move {
            let (code, headers, _) = status_of(request).await;
            code == 401 && headers["www-authenticate"].to_str().unwrap().contains(&expected)
        }
    };
    for method in ["initialize", "server/discover", "tools/list", "tools/call", "prompts/list", "prompts/get", "resources/list", "resources/read", "skills/list", "ping"] {
        assert!(refused(f.rpc(method, json!({}))).await, "{method}");
    }
    for verb in ["GET", "POST", "PUT", "DELETE", "OPTIONS", "HEAD"] {
        assert!(refused(f.http.request(verb.parse().unwrap(), f.url("/mcp"))).await, "{verb}");
    }
    let list = || f.rpc("tools/list", json!({}));
    let bearer = format!("Bearer {}", f.access);
    for value in ["", "Bearer", "Bearer ", "Basic dXNlcjpwYXNz", "Bearer internal", &f.access, &format!("Bearer {}", f.refresh), &format!("{bearer}x"), &format!("Token {}", f.access)] {
        assert!(refused(list().header("authorization", value)).await, "{value}");
    }
    assert!(refused(list().header("authorization", &bearer).header("authorization", &bearer)).await);
    assert!(refused(list().header("x-forwarded-for", "127.0.0.1").header("cookie", format!("access_token={}", f.access))).await);
    let query = f.http.post(f.url(&format!("/mcp?access_token={}", f.access))).header("accept", "application/json, text/event-stream").json(&json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }));
    assert!(refused(query).await);
    assert_eq!(status_of(list().header("authorization", &bearer)).await.0, 200);
    let found: Value = f.http.get(&metadata).send().await.unwrap().json().await.unwrap();
    assert_eq!((&found["resource"], &found["authorization_servers"]), (&json!(f.url("/mcp")), &json!([f.auth.origin()])));
    let client = f.auth.connected(now())[0].id.clone();
    f.auth.disconnect(&client).unwrap();
    assert!(refused(list().header("authorization", &bearer)).await);
}

/// `--mcp` used to start a separate mode. It is now an unknown flag like any other.
#[test]
fn the_old_mcp_flag_is_ignored() {
    let args = |all: &[&str]| crate::document_args(&all.iter().map(|a| a.to_string()).collect::<Vec<_>>(), std::path::Path::new("/"));
    assert!(args(&["app", "--mcp"]).is_empty());
    assert_eq!(args(&["app", "--mcp", "/a.md"]), args(&["app", "/a.md"]));
}

#[tokio::test]
async fn turns_strangers_away() {
    let f = Fixture::new().await;
    let (code, headers, _) = status_of(f.rpc("tools/list", json!({}))).await;
    let challenge = headers["www-authenticate"].to_str().unwrap();
    assert_eq!((code, challenge), (401, format!(r#"Bearer resource_metadata="{}", scope="full""#, f.url("/.well-known/oauth-protected-resource/mcp")).as_str()));
    let (code, headers, _) = status_of(f.rpc("tools/list", json!({})).bearer_auth("wrong")).await;
    assert!(code == 401 && headers["www-authenticate"].to_str().unwrap().contains("invalid_token"));
    let good = || f.rpc("tools/list", json!({})).bearer_auth(&f.access);
    assert_eq!(status_of(good()).await.0, 200);
    let port = f.auth.port();
    for host in ["evil.example".to_string(), format!("evil.example:{port}"), "127.0.0.1".into(), format!("localhost:{port}")] {
        assert_eq!(status_of(good().header("host", &host)).await.0, 403, "{host}");
    }
    for origin in ["https://evil.example", "null", "http://127.0.0.1:1"] {
        assert_eq!(status_of(good().header("origin", origin)).await.0, 403, "{origin}");
        assert_eq!(status_of(f.http.post(f.url("/token")).header("origin", origin).body("")).await.0, 403);
    }
    assert_eq!(status_of(f.http.get(f.url("/mcp")).bearer_auth(&f.access)).await.0, 405);
    assert_eq!(status_of(f.http.get(f.url("/other"))).await.0, 404);
    let big = f.rpc("tools/call", json!({ "name": "echo", "arguments": { "x": "x".repeat(17 * 1024 * 1024) } }));
    assert_eq!(status_of(big.bearer_auth(&f.access)).await.0, 413);
    let form = f.http.post(f.url("/token")).header("content-type", "application/x-www-form-urlencoded");
    assert_eq!(status_of(form.body("a=".to_string() + &"x".repeat(20_000))).await.0, 413);
    assert_eq!(status_of(f.http.post(f.url("/register")).body("{}")).await.0, 415);
}

#[tokio::test]
async fn signs_in_only_after_the_user_allows_it() {
    let f = Fixture::new().await;
    let meta: Value = f.http.get(f.url("/.well-known/oauth-authorization-server")).send().await.unwrap().json().await.unwrap();
    assert_eq!((meta["issuer"].as_str().unwrap(), &meta["code_challenge_methods_supported"]), (f.auth.origin().as_str(), &json!(["S256"])));
    let named = json!({ "client_name": "<img src=x onerror=alert(1)>", "redirect_uris": ["http://localhost/cb"] });
    let reply = f.http.post(f.url("/register")).json(&named).send().await.unwrap();
    assert_eq!(reply.status(), 201);
    let id = reply.json::<Value>().await.unwrap()["client_id"].as_str().unwrap().to_owned();
    let challenge = challenge();
    let query = [("response_type", "code"), ("client_id", &id), ("redirect_uri", "http://localhost:9/cb"), ("code_challenge", &challenge), ("code_challenge_method", "S256"), ("state", "abc")];
    let open = || f.http.get(f.url("/authorize")).query(&query);
    for dest in ["iframe", "image"] {
        assert_eq!(status_of(open().header("sec-fetch-dest", dest)).await.0, 403);
    }
    let (code, headers, html) = status_of(open()).await;
    assert!(code == 200 && html.contains("&lt;img src=x") && !html.contains("<img") && !html.contains("<button"));
    assert!(headers["content-security-policy"].to_str().unwrap().contains("frame-ancestors 'none'") && headers["x-frame-options"] == "DENY" && headers["cache-control"] == "no-store");
    let secret = html.split("data-id=\"").nth(1).unwrap().split('"').next().unwrap().to_owned();
    let ask = || async { f.http.get(f.url(&format!("/authorize/status?id={secret}"))).send().await.unwrap().json::<Value>().await.unwrap() };
    assert_eq!(ask().await["state"], "waiting");
    let approval = f.asked.lock().unwrap()[0].clone();
    assert_eq!((approval.redirect.as_str(), approval.site), ("http://localhost:9/cb", None));
    f.auth.decide(approval.id, true, now()).unwrap();
    let target = ask().await["redirect"].as_str().unwrap().to_owned();
    assert!(target.starts_with("http://localhost:9/cb?code=") && target.contains("state=abc"));
    let code = target.split("code=").nth(1).unwrap().split('&').next().unwrap();
    let form = [("grant_type", "authorization_code"), ("client_id", &id), ("code", code), ("code_verifier", VERIFIER)];
    let tokens: Value = f.http.post(f.url("/token")).form(&form).send().await.unwrap().json().await.unwrap();
    let access = tokens["access_token"].as_str().unwrap();
    assert_eq!(status_of(f.rpc("tools/list", json!({})).bearer_auth(access)).await.0, 200);
    let (code, _, body) = status_of(f.http.post(f.url("/token")).form(&form)).await;
    assert!(code == 400 && body.contains("invalid_grant"));
    assert_eq!(status_of(f.rpc("tools/list", json!({})).bearer_auth(access)).await.0, 401);
    f.hub.page_gone();
    assert_eq!(status_of(open()).await.0, 503, "nobody could answer without a page");
}

#[tokio::test]
async fn a_taken_port_is_an_error_and_a_stopped_one_is_free() {
    let mut f = Fixture::new().await;
    let port = f.auth.port();
    assert!(bind(port).unwrap_err().contains(&format!("Port {port} is already in use. ")));
    f.server.take().unwrap().stop().await;
    assert!(bind(port).is_ok());
    assert!(f.rpc("tools/list", json!({})).send().await.is_err());
    assert_eq!(Config::load(f.dir.path()).port, port);
}

#[test]
fn reads_and_writes_only_what_was_asked() {
    let dir = tempfile::tempdir().unwrap();
    let at = |name: &str| dir.path().join(name);
    write_file(&at("a.md"), b"one", false).unwrap();
    assert!(write_file(&at("a.md"), b"two", false).unwrap_err().contains("already exists"));
    assert_eq!(open_document(&at("a.md")).unwrap().content, "one");
    write_file(&at("a.md"), b"two", true).unwrap();
    assert_eq!(open_document(&at("a.md")).unwrap().content, "two");
    write_file(&at("b.PNG"), b"x", true).unwrap();
    for name in ["run.sh", "none", ".md"] {
        assert!(write_file(&at(name), b"x", true).is_err(), "{name}");
    }
    assert!(write_file(&at("missing/a.md"), b"x", false).unwrap_err().contains("does not exist"));
    assert!(open_document(&at("gone.md")).unwrap_err().contains("does not exist"));
    std::fs::create_dir(at("folder.md")).unwrap();
    assert!(open_document(&at("folder.md")).is_err() && write_file(&at("folder.md"), b"x", true).is_err());
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 3);
}

#[cfg(unix)]
#[test]
fn links_cannot_reach_other_kinds_of_files() {
    use std::os::unix::fs::symlink;
    let dir = tempfile::tempdir().unwrap();
    let at = |name: &str| dir.path().join(name);
    std::fs::write(at("secret"), "key").unwrap();
    symlink(at("secret"), at("link.md")).unwrap();
    assert!(open_document(&at("link.md")).is_err() && write_file(&at("link.md"), b"x", true).is_err());
    assert_eq!(std::fs::read_to_string(at("secret")).unwrap(), "key");
    std::fs::write(at("real.md"), "old").unwrap();
    symlink(at("real.md"), at("good.md")).unwrap();
    write_file(&at("good.md"), b"new", true).unwrap();
    // A document opened through a link is the real file, so it cannot be open twice under two names.
    let doc = open_document(&at("good.md")).unwrap();
    assert_eq!((doc.content.as_str(), doc.name.as_str()), ("new", "real.md"));
    assert_eq!(doc.path, files::resolve(&at("real.md")).to_string_lossy());
    symlink(at("nowhere.md"), at("dangling.md")).unwrap();
    assert!(write_file(&at("dangling.md"), b"x", false).is_err() && !at("nowhere.md").exists());
}

#[test]
fn reads_only_images_for_a_board() {
    let dir = tempfile::tempdir().unwrap();
    let at = |name: &str| dir.path().join(name);
    std::fs::write(at("a.PNG"), "pixels").unwrap();
    std::fs::write(at("secret"), "key").unwrap();
    assert_eq!(read_image(&at("a.PNG")).unwrap(), b"pixels");
    assert!(read_image(&at("secret")).unwrap_err().contains("images"));
    assert!(read_image(&at("gone.png")).unwrap_err().contains("does not exist"));
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(at("secret"), at("link.png")).unwrap();
        assert!(read_image(&at("link.png")).is_err());
    }
}
