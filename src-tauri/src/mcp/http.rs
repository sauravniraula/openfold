//! The local HTTP server: sign-in pages and endpoints, and the MCP endpoint behind them.

use super::client_id::Documents;
use super::hub::Hub;
use super::oauth::{now, random, Auth, Form, Progress, Refused, Stop, SCOPE};
use super::APP;
use http_body_util::{combinators::BoxBody, BodyExt, Full};
use hyper::body::{Bytes, Incoming};
use hyper::header::{self, HeaderMap, HeaderValue};
use hyper::{Method, Request, Response, StatusCode};
use hyper_util::rt::{TokioIo, TokioTimer};
use rmcp::transport::streamable_http_server::session::never::NeverSessionManager;
use rmcp::transport::streamable_http_server::{StreamableHttpServerConfig, StreamableHttpService};
use serde_json::{json, Value};
use std::convert::Infallible;
use std::io::ErrorKind;
use std::net::{Ipv4Addr, TcpListener};
use std::sync::Arc;
use std::time::Duration;
use tauri::async_runtime::{spawn, JoinHandle};
use tokio_util::sync::CancellationToken;

/// Room for documents and pasted images.
const MAX_MESSAGE: usize = 16 * 1024 * 1024;
const MAX_FORM: usize = 16 * 1024;

type Reply = Response<BoxBody<Bytes, Infallible>>;

pub struct Server {
    stop: CancellationToken,
    accepting: JoinHandle<()>,
}

/// Only this computer can connect. The port is never swapped silently, because apps save the URL.
/// The first sentence of an error is what went wrong; the MCP dialog shows it as the title.
pub fn bind(port: u16) -> Result<TcpListener, String> {
    TcpListener::bind((Ipv4Addr::LOCALHOST, port)).map_err(|e| match e.kind() {
        ErrorKind::AddrInUse => format!("Port {port} is already in use. Another program has it. Close that program and try again, or give {APP} another port."),
        ErrorKind::PermissionDenied => format!("Port {port} can’t be used. This computer does not let {APP} have it. Choose another port."),
        _ => format!("Port {port} can’t be used. {e}"),
    })
}

impl Server {
    pub fn start(listener: TcpListener, hub: Arc<Hub>, auth: Arc<Auth>) -> Server {
        let stop = CancellationToken::new();
        let accepting = spawn(accept(listener, Arc::new(App::new(hub, auth)), stop.clone()));
        Server { stop, accepting }
    }

    /// Ends every connection and returns once the port is free again.
    pub async fn stop(self) {
        self.stop.cancel();
        let _ = self.accepting.await;
    }
}

async fn accept(listener: TcpListener, app: Arc<App>, stop: CancellationToken) {
    let ready = listener.set_nonblocking(true).and_then(|_| tokio::net::TcpListener::from_std(listener));
    let Ok(listener) = ready else { return };
    loop {
        let stream = tokio::select! {
            _ = stop.cancelled() => return,
            accepted = listener.accept() => match accepted {
                Ok((stream, _)) => stream,
                // Out of file handles, for example. Waiting avoids a busy loop.
                Err(_) => { tokio::time::sleep(Duration::from_millis(200)).await; continue }
            }
        };
        let (app, stop) = (app.clone(), stop.clone());
        tokio::spawn(async move {
            let service = hyper::service::service_fn(move |request| {
                let app = app.clone();
                async move { Ok::<_, Infallible>(app.answer(request).await) }
            });
            let mut http = hyper::server::conn::http1::Builder::new();
            http.timer(TokioTimer::new()).header_read_timeout(Duration::from_secs(30));
            tokio::select! {
                _ = http.serve_connection(TokioIo::new(stream), service) => {}
                _ = stop.cancelled() => {}
            }
        });
    }
}

struct App {
    auth: Arc<Auth>,
    hub: Arc<Hub>,
    documents: Documents,
    mcp: StreamableHttpService<Arc<Hub>, NeverSessionManager>,
}

impl App {
    fn new(hub: Arc<Hub>, auth: Arc<Auth>) -> App {
        // Without sessions a client keeps working after this app restarts.
        let config = StreamableHttpServerConfig::default().with_legacy_session_mode(false).with_json_response(true).with_max_request_body_bytes(MAX_MESSAGE);
        let page = hub.clone();
        App { auth, hub: page, documents: Documents::new(), mcp: StreamableHttpService::new(move || Ok(hub.clone()), Arc::default(), config) }
    }

    async fn answer(&self, request: Request<Incoming>) -> Reply {
        if let Some(problem) = self.foreign(request.method(), request.headers()) {
            return text(StatusCode::FORBIDDEN, problem);
        }
        let path = request.uri().path().to_owned();
        match (request.method(), path.as_str()) {
            (_, "/mcp") => self.mcp(request).await,
            (&Method::GET, "/.well-known/oauth-protected-resource/mcp" | "/.well-known/oauth-protected-resource") => reply_json(StatusCode::OK, &self.auth.resource_metadata()),
            (&Method::GET, "/.well-known/oauth-authorization-server") => reply_json(StatusCode::OK, &self.auth.server_metadata()),
            (&Method::GET, "/authorize") => self.authorize(request).await,
            (&Method::GET, "/authorize/status") => self.status(request),
            (&Method::POST, "/register") => finish(StatusCode::CREATED, self.register(request).await),
            (&Method::POST, "/token") => finish(StatusCode::OK, self.token(request).await),
            (&Method::POST, "/revoke") => finish(StatusCode::OK, self.revoke(request).await),
            _ => text(StatusCode::NOT_FOUND, "Not found"),
        }
    }

    /// A web page can send requests here through the user's browser. Its own name in `Host` means
    /// DNS rebinding, and its address in `Origin` means a cross-site request.
    fn foreign(&self, method: &Method, headers: &HeaderMap) -> Option<&'static str> {
        let origin = self.auth.origin();
        if single(headers, header::HOST) != origin.strip_prefix("http://") {
            return Some("Use the exact address shown in the app, which starts with http://127.0.0.1");
        }
        let elsewhere = headers.contains_key(header::ORIGIN) && single(headers, header::ORIGIN) != Some(&origin);
        (elsewhere && method != Method::GET).then_some("Web pages cannot use this server")
    }

    async fn mcp(&self, request: Request<Incoming>) -> Reply {
        let bearer = single(request.headers(), header::AUTHORIZATION).and_then(|v| v.split_once(' ')).filter(|(scheme, _)| scheme.eq_ignore_ascii_case("bearer"));
        if bearer.is_some_and(|(_, token)| self.auth.accepts(token.trim(), now())) {
            let size = single(request.headers(), header::CONTENT_LENGTH).and_then(|v| v.parse::<usize>().ok());
            if size.is_some_and(|size| size > MAX_MESSAGE) {
                // Hanging up while the client still sends would reset the connection, and it would never see the answer.
                let mut body = request.into_body();
                let mut left = 4 * MAX_MESSAGE;
                let _ = tokio::time::timeout(Duration::from_secs(10), async {
                    while let Some(Ok(frame)) = body.frame().await {
                        left = left.saturating_sub(frame.data_ref().map_or(0, Bytes::len));
                        if left == 0 { break }
                    }
                }).await;
                return text(StatusCode::PAYLOAD_TOO_LARGE, "The message is too large");
            }
            return self.mcp.handle(request).await;
        }
        let problem = if request.headers().contains_key(header::AUTHORIZATION) { r#"error="invalid_token", "# } else { "" };
        let challenge = format!(r#"Bearer {problem}resource_metadata="{}/.well-known/oauth-protected-resource/mcp", scope="{SCOPE}""#, self.auth.origin());
        let mut reply = text(StatusCode::UNAUTHORIZED, "Sign in first");
        reply.headers_mut().insert(header::WWW_AUTHENTICATE, challenge.parse().expect("a plain header"));
        reply
    }

    async fn authorize(&self, request: Request<Incoming>) -> Reply {
        // Images and frames in a web page must not be able to open the dialog.
        if single(request.headers(), "sec-fetch-dest").is_some_and(|dest| dest != "document") {
            return text(StatusCode::FORBIDDEN, "Open this page in a browser tab");
        }
        let now = now();
        let problem = |status: u16, why: &str| page(StatusCode::from_u16(status).unwrap_or(StatusCode::BAD_REQUEST), "The sign-in could not start", why, None);
        let form = match Form::parse(request.uri().query().unwrap_or_default().as_bytes()) {
            Ok(form) => form,
            Err(e) => return problem(400, &e.text),
        };
        let Some(id) = form.get("client_id") else { return problem(400, "The app did not say who it is.") };
        if !self.auth.may_sign_in(now) {
            return problem(429, "Too many apps are asking at once. Answer the open requests or try again in a minute.");
        }
        let client = match self.auth.registered(id).filter(|_| !id.starts_with("https://")) {
            Some(client) => client,
            None if id.starts_with("https://") => match self.documents.get(id, now).await {
                Ok(client) => client,
                Err(e) => return problem(400, &e),
            },
            None => return problem(400, &format!("{APP} does not know this app. Remove the connection in the app and add it again.")),
        };
        // The dialog lives in the page, which may still be loading right after the start.
        if let Err(e) = self.hub.ready().await {
            return problem(503, &e);
        }
        let name = client.name.clone();
        match self.auth.authorize(client, &form, now) {
            Ok(secret) => page(StatusCode::OK, &format!("Allow {name} in {APP}"), &format!("{APP} is asking you whether this app may connect. Answer there to continue."), Some(&secret)),
            Err(Stop::Page(status, why)) => problem(status, &why),
            Err(Stop::Redirect(url)) => {
                let mut reply = text(StatusCode::FOUND, "");
                reply.headers_mut().insert(header::LOCATION, url.parse().expect("checked to be ASCII"));
                reply
            }
        }
    }

    fn status(&self, request: Request<Incoming>) -> Reply {
        let secret = request.uri().query().and_then(|q| q.strip_prefix("id=")).unwrap_or_default();
        let state = match self.auth.progress(secret, now()) {
            Progress::Waiting => json!({ "state": "waiting" }),
            Progress::Done(url) => json!({ "state": "done", "redirect": url }),
            Progress::Gone => json!({ "state": "gone" }),
        };
        reply_json(StatusCode::OK, &state)
    }

    async fn register(&self, request: Request<Incoming>) -> Result<Value, Refused> {
        let metadata = serde_json::from_slice(&body(request, "application/json").await?);
        let metadata: Value = metadata.map_err(|_| invalid("invalid_client_metadata", "The body is not JSON"))?;
        self.auth.register(&metadata, now())
    }

    async fn token(&self, request: Request<Incoming>) -> Result<Value, Refused> {
        self.auth.token(&form(request).await?, now())
    }

    async fn revoke(&self, request: Request<Incoming>) -> Result<Value, Refused> {
        self.auth.revoke(&form(request).await?).map(|_| json!({}))
    }
}

/// A header that appears exactly once. A repeated one could be read differently elsewhere.
fn single(headers: &HeaderMap, name: impl header::AsHeaderName) -> Option<&str> {
    let mut all = headers.get_all(name).iter();
    let first = all.next()?.to_str().ok()?;
    all.next().is_none().then_some(first)
}

fn invalid(code: &'static str, text: &str) -> Refused {
    Refused { status: 400, code, text: text.into() }
}

/// How much of a form that is too large is read and dropped. Hanging up earlier would reset the connection, and the client would never see the answer.
const DRAIN: usize = 1 << 20;

async fn body(request: Request<Incoming>, kind: &str) -> Result<Bytes, Refused> {
    let given = single(request.headers(), header::CONTENT_TYPE).and_then(|v| v.split(';').next()).unwrap_or_default();
    if !given.trim().eq_ignore_ascii_case(kind) {
        return Err(Refused { status: 415, code: "invalid_request", text: format!("Content-Type must be {kind}") });
    }
    let read = tokio::time::timeout(Duration::from_secs(10), async {
        let (mut body, mut form, mut size) = (request.into_body(), Vec::new(), 0);
        while let Some(frame) = body.frame().await {
            let Ok(part) = frame.map_err(drop)?.into_data() else { continue };
            size += part.len();
            if size <= MAX_FORM {
                form.extend_from_slice(&part);
            } else if size > DRAIN {
                break;
            }
        }
        if size > MAX_FORM { Err(()) } else { Ok(Bytes::from(form)) }
    }).await;
    match read {
        Ok(Ok(body)) => Ok(body),
        Ok(Err(_)) => Err(Refused { status: 413, code: "invalid_request", text: "The request is too large or was cut off".into() }),
        Err(_) => Err(Refused { status: 408, code: "invalid_request", text: "The request took too long".into() }),
    }
}

async fn form(request: Request<Incoming>) -> Result<Form, Refused> {
    Form::parse(&body(request, "application/x-www-form-urlencoded").await?)
}

fn reply(status: StatusCode, kind: &'static str, body: String) -> Reply {
    let mut reply = Response::new(Full::new(Bytes::from(body)).boxed());
    *reply.status_mut() = status;
    for (name, value) in [(header::CONTENT_TYPE, kind), (header::CACHE_CONTROL, "no-store"), (header::X_CONTENT_TYPE_OPTIONS, "nosniff")] {
        reply.headers_mut().insert(name, HeaderValue::from_static(value));
    }
    reply
}

fn text(status: StatusCode, body: &str) -> Reply {
    reply(status, "text/plain; charset=utf-8", body.into())
}

fn reply_json(status: StatusCode, value: &Value) -> Reply {
    reply(status, "application/json", value.to_string())
}

fn finish(ok: StatusCode, result: Result<Value, Refused>) -> Reply {
    match result {
        Ok(value) => reply_json(ok, &value),
        Err(e) => reply_json(StatusCode::from_u16(e.status).unwrap_or(StatusCode::BAD_REQUEST), &json!({ "error": e.code, "error_description": e.text })),
    }
}

fn esc(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&#39;")
}

const STYLE: &str = "html{color-scheme:light dark;font:16px/1.5 -apple-system,'Segoe UI',Roboto,sans-serif}body{max-width:460px;margin:22vh auto;padding:0 24px;text-align:center}h1{font-size:22px;overflow-wrap:anywhere}p{opacity:.75;overflow-wrap:anywhere}";
/// Has no button on purpose: only the dialog in this app can approve.
const WAIT: &str = r#"const say = (h, p) => { document.querySelector('h1').textContent = h; document.querySelector('p').textContent = p };
let misses = 0;
const ask = async () => {
  try {
    const r = await (await fetch('/authorize/status?id=' + document.body.dataset.id, { cache: 'no-store' })).json();
    misses = 0;
    if (r.state === 'done') { say('You can close this tab', 'Go back to the app to continue.'); return location.replace(r.redirect) }
    if (r.state === 'gone') return say('This request has expired', 'Start again from the app.');
  } catch { if (++misses > 5) return say(document.title + " is not answering", "Open " + document.title + " and start again from the app.") }
  setTimeout(ask, 700);
};
ask();"#;

fn page(status: StatusCode, title: &str, message: &str, waiting: Option<&str>) -> Reply {
    let nonce = random();
    let script = waiting.map(|_| format!("<script nonce=\"{nonce}\">{WAIT}</script>")).unwrap_or_default();
    let html = format!(
        "<!doctype html><html lang=\"en\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width\"><title>{APP}</title><style nonce=\"{nonce}\">{STYLE}</style><body data-id=\"{}\"><h1>{}</h1><p>{}</p>{script}",
        waiting.unwrap_or_default(), esc(title), esc(message)
    );
    let mut page = reply(status, "text/html; charset=utf-8", html);
    let policy = format!("default-src 'none'; script-src 'nonce-{nonce}'; style-src 'nonce-{nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
    page.headers_mut().insert(header::CONTENT_SECURITY_POLICY, policy.parse().expect("a plain header"));
    page.headers_mut().insert(header::X_FRAME_OPTIONS, HeaderValue::from_static("DENY"));
    page.headers_mut().insert(header::REFERRER_POLICY, HeaderValue::from_static("no-referrer"));
    page
}
