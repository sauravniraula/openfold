//! The authorization server and token checks: MCP authorization 2026-07-28, which profiles OAuth 2.1.
//! Holds no HTTP code. There are no accounts, so signing in means the user allows a client in this app.

use super::config::Config;
use super::APP;
use base64::prelude::{Engine, BASE64_URL_SAFE_NO_PAD};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, VecDeque};
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use subtle::ConstantTimeEq;
use url::{Host, Url};

const SECOND: u64 = 1000;
const MINUTE: u64 = 60 * SECOND;
const APPROVAL_LIFE: u64 = 5 * MINUTE;
const CODE_LIFE: u64 = MINUTE;
const ACCESS_LIFE: u64 = 60 * MINUTE;
/// Counted from the last refresh, so an app in regular use stays connected.
const REFRESH_LIFE: u64 = 60 * 24 * 60 * MINUTE;
const MAX_PENDING: usize = 5;
const MAX_CLIENTS: usize = 200;
const MAX_GRANTS: usize = 200;
/// The one permission there is: an agent can do whatever the user can do in this app.
pub const SCOPE: &str = "full";

/// Milliseconds since 1970.
pub fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64
}

pub fn random() -> String {
    let mut bytes = [0u8; 32];
    getrandom::fill(&mut bytes).expect("the system has a random source");
    hex(&bytes)
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn hash(secret: &str) -> String {
    hex(&Sha256::digest(secret))
}

fn same(a: &str, b: &str) -> bool {
    a.as_bytes().ct_eq(b.as_bytes()).into()
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Client {
    pub id: String,
    pub name: String,
    pub redirects: Vec<String>,
    pub created: u64,
}

/// One approval by the user. Every token belongs to a grant, and revoking removes the grant.
#[derive(Serialize, Deserialize, Clone)]
pub struct Grant {
    id: String,
    client: String,
    /// The server URL the tokens were issued for.
    audience: String,
    access: Vec<Access>,
    refresh: String,
    expires: u64,
    used: Option<u64>,
}

#[derive(Serialize, Deserialize, Clone)]
struct Access {
    hash: String,
    expires: u64,
}

/// What the approval dialog shows.
#[derive(Serialize, Clone, Debug)]
pub struct Approval {
    pub id: u64,
    pub client: String,
    pub redirect: String,
    /// The site that vouches for the client, or `None` when the client only described itself.
    pub site: Option<String>,
    pub expires: u64,
}

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Connected {
    pub id: String,
    pub name: String,
    pub last_used: Option<u64>,
}

struct Pending {
    /// Known only to the waiting page.
    secret: String,
    approval: Approval,
    client: Client,
    redirect: String,
    challenge: String,
    state: Option<String>,
    allowed: Option<bool>,
}

struct Code {
    hash: String,
    client: Client,
    redirect: String,
    challenge: String,
    expires: u64,
    /// `None` until redeemed. Afterwards the grant to revoke if the code shows up again.
    used: Option<String>,
}

/// An error in the shape OAuth clients expect.
#[derive(Debug)]
pub struct Refused {
    pub status: u16,
    pub code: &'static str,
    pub text: String,
}

fn refused(code: &'static str, text: impl Into<String>) -> Refused {
    Refused { status: if code == "invalid_client" { 401 } else { 400 }, code, text: text.into() }
}

fn broken(text: String) -> Refused {
    Refused { status: 500, code: "server_error", text }
}

/// Why `/authorize` did not start.
#[derive(Debug)]
pub enum Stop {
    /// Explain it in the browser. Used whenever the redirect target cannot be trusted.
    Page(u16, String),
    Redirect(String),
}

pub enum Progress {
    Waiting,
    Done(String),
    Gone,
}

/// Request parameters. OAuth forbids repeating any of them except `resource`.
pub struct Form {
    values: HashMap<String, String>,
    resources: Vec<String>,
}

impl Form {
    pub fn parse(encoded: &[u8]) -> Result<Form, Refused> {
        let mut form = Form { values: HashMap::new(), resources: vec![] };
        for (key, value) in url::form_urlencoded::parse(encoded) {
            if key == "resource" {
                form.resources.push(value.into_owned());
            } else if form.values.insert(key.to_string(), value.into_owned()).is_some() {
                return Err(refused("invalid_request", format!("{} appears more than once", clean(&key))));
            }
        }
        Ok(form)
    }
    pub fn get(&self, key: &str) -> Option<&str> {
        self.values.get(key).map(String::as_str).filter(|v| !v.is_empty())
    }
    fn need(&self, key: &str) -> Result<&str, Refused> {
        self.get(key).ok_or_else(|| refused("invalid_request", format!("{key} is missing")))
    }
}

/// A limit on how often something may happen per minute.
#[derive(Default)]
struct Rate(VecDeque<u64>);

impl Rate {
    fn allow(&mut self, limit: usize, now: u64) -> bool {
        self.0.retain(|t| now.saturating_sub(*t) < MINUTE);
        let ok = self.0.len() < limit;
        if ok {
            self.0.push_back(now);
        }
        ok
    }
}

#[derive(Default)]
struct State {
    config: Config,
    pending: Vec<Pending>,
    codes: Vec<Code>,
    next: u64,
    sign_ins: Rate,
    registrations: Rate,
}

pub struct Auth {
    dir: PathBuf,
    state: Mutex<State>,
    /// Brings this app forward with the approval dialog.
    ask: Box<dyn Fn(Approval) -> Result<(), String> + Send + Sync>,
    changed: Box<dyn Fn() + Send + Sync>,
}

/// Client-supplied text for display: no control or direction-changing characters, and short.
pub fn clean(text: &str) -> String {
    let hidden = |c: &char| c.is_control() || matches!(*c, '\u{61c}' | '\u{200b}'..='\u{200f}' | '\u{2028}'..='\u{202e}' | '\u{2060}'..='\u{206f}' | '\u{feff}');
    let visible: String = text.chars().map(|c| if c.is_whitespace() { ' ' } else { c }).filter(|c| !hidden(c)).collect();
    visible.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(60).collect()
}

fn is_loopback(url: &Url) -> bool {
    match url.host() {
        Some(Host::Ipv4(ip)) => ip.is_loopback(),
        Some(Host::Ipv6(ip)) => ip.is_loopback(),
        Some(Host::Domain(name)) => name == "localhost",
        None => false,
    }
}

/// The MCP specification allows only HTTPS and loopback redirects.
fn redirect(uri: &str) -> Option<Url> {
    let url = Url::parse(uri).ok().filter(|_| uri.len() <= 2048 && uri.bytes().all(|b| b.is_ascii_graphic()))?;
    let plain = url.username().is_empty() && url.password().is_none() && url.fragment().is_none();
    let safe = url.scheme() == "https" || (url.scheme() == "http" && is_loopback(&url));
    (plain && safe).then_some(url)
}

/// Exact match, except that an app listening on this computer may pick any port (RFC 8252 §7.3).
fn redirect_matches(registered: &str, asked: &str) -> bool {
    let (Some(a), Some(b)) = (redirect(registered), redirect(asked)) else { return false };
    let any_port = a.scheme() == "http" && b.scheme() == "http" && a.host() == b.host();
    registered == asked || (any_port && a.path() == b.path() && a.query() == b.query())
}

fn with_params(uri: &str, params: &[(&str, &str)]) -> String {
    let query: String = url::form_urlencoded::Serializer::new(String::new()).extend_pairs(params).finish();
    format!("{uri}{}{query}", if uri.contains('?') { '&' } else { '?' })
}

/// Reads the client metadata shared by dynamic registration and client ID metadata documents.
pub fn describe(id: String, metadata: &Value, now: u64) -> Result<Client, Refused> {
    let listed = metadata["redirect_uris"].as_array().ok_or_else(|| refused("invalid_redirect_uri", "redirect_uris is missing"))?;
    let redirects: Vec<String> = listed.iter().filter_map(Value::as_str).filter(|u| redirect(u).is_some()).take(20).map(str::to_owned).collect();
    if redirects.is_empty() {
        return Err(refused("invalid_redirect_uri", format!("{APP} only accepts redirect addresses that use https or point to this computer")));
    }
    let name = clean(metadata["client_name"].as_str().unwrap_or_default());
    Ok(Client { id, name: if name.is_empty() { "Unnamed app".into() } else { name }, redirects, created: now })
}

impl Auth {
    pub fn new(dir: PathBuf, ask: impl Fn(Approval) -> Result<(), String> + Send + Sync + 'static, changed: impl Fn() + Send + Sync + 'static) -> Auth {
        let state = State { config: Config::load(&dir), next: 1, ..State::default() };
        Auth { dir, state: Mutex::new(state), ask: Box::new(ask), changed: Box::new(changed) }
    }

    /// Runs `change` and stores the result. On a write error the caller reports it.
    fn change<T>(&self, change: impl FnOnce(&mut State) -> T) -> Result<T, String> {
        let mut state = self.state.lock().unwrap();
        let out = change(&mut state);
        state.config.save(&self.dir)?;
        drop(state);
        (self.changed)();
        Ok(out)
    }

    pub fn enabled(&self) -> bool {
        self.state.lock().unwrap().config.enabled
    }
    pub fn set_enabled(&self, on: bool) -> Result<(), String> {
        self.change(|s| s.config.enabled = on)
    }
    pub fn port(&self) -> u16 {
        self.state.lock().unwrap().config.port
    }
    /// Tokens are bound to the server's address, so apps have to sign in again after a change.
    pub fn set_port(&self, port: u16) -> Result<(), String> {
        self.change(|s| {
            if s.config.port != port {
                s.config.port = port;
                s.config.grants.clear();
                s.pending.clear();
                s.codes.clear();
            }
        })
    }

    pub fn origin(&self) -> String {
        format!("http://127.0.0.1:{}", self.port())
    }
    pub fn resource(&self) -> String {
        format!("{}/mcp", self.origin())
    }

    pub fn resource_metadata(&self) -> Value {
        json!({ "resource": self.resource(), "authorization_servers": [self.origin()], "scopes_supported": [SCOPE], "bearer_methods_supported": ["header"], "resource_name": APP })
    }
    pub fn server_metadata(&self) -> Value {
        let origin = self.origin();
        json!({
            "issuer": origin,
            "authorization_endpoint": format!("{origin}/authorize"),
            "token_endpoint": format!("{origin}/token"),
            "registration_endpoint": format!("{origin}/register"),
            "revocation_endpoint": format!("{origin}/revoke"),
            "scopes_supported": [SCOPE],
            "response_types_supported": ["code"],
            "response_modes_supported": ["query"],
            "grant_types_supported": ["authorization_code", "refresh_token"],
            "token_endpoint_auth_methods_supported": ["none"],
            "revocation_endpoint_auth_methods_supported": ["none"],
            "code_challenge_methods_supported": ["S256"],
            "authorization_response_iss_parameter_supported": true,
            "client_id_metadata_document_supported": true
        })
    }

    /// Dynamic client registration (RFC 7591). Registrations are kept, because clients reuse their
    /// ID for good, and grant nothing without an approval.
    pub fn register(&self, metadata: &Value, now: u64) -> Result<Value, Refused> {
        if !self.state.lock().unwrap().registrations.allow(20, now) {
            return Err(Refused { status: 429, code: "temporarily_unavailable", text: "Too many registrations. Try again in a minute".into() });
        }
        let client = describe(random(), metadata, now)?;
        self.change(|s| {
            let config = &mut s.config;
            while config.clients.len() >= MAX_CLIENTS {
                let unused = config.clients.iter().position(|c| !config.grants.iter().any(|g| g.client == c.id));
                config.clients.remove(unused.unwrap_or(0));
            }
            config.clients.push(client.clone());
        })
        .map_err(broken)?;
        // Every client is public: a secret in an app on the user's computer would not be one.
        Ok(json!({
            "client_id": client.id, "client_id_issued_at": now / SECOND, "client_name": client.name, "redirect_uris": client.redirects,
            "grant_types": ["authorization_code", "refresh_token"], "response_types": ["code"], "token_endpoint_auth_method": "none", "scope": SCOPE
        }))
    }

    /// Called before anything else in a sign-in, including the download of a client's document.
    pub fn may_sign_in(&self, now: u64) -> bool {
        let mut state = self.state.lock().unwrap();
        state.expire(now);
        state.pending.iter().filter(|p| p.allowed.is_none()).count() < MAX_PENDING && state.sign_ins.allow(10, now)
    }

    pub fn registered(&self, id: &str) -> Option<Client> {
        self.state.lock().unwrap().config.clients.iter().find(|c| c.id == id).cloned()
    }

    /// Starts a sign-in and asks the user in this app. Returns the secret for the waiting page.
    pub fn authorize(&self, client: Client, form: &Form, now: u64) -> Result<String, Stop> {
        let target = form.get("redirect_uri").filter(|uri| client.redirects.iter().any(|r| redirect_matches(r, uri)));
        let Some(target) = target else {
            return Err(Stop::Page(400, "The address this app wants to return to is not one it registered.".into()));
        };
        let state = form.get("state");
        // Sending the browser elsewhere without asking the user would make this app an open redirector,
        // so only an app on this computer hears about its mistakes directly.
        let mistake = |e: Refused| match redirect(target).is_some_and(|url| url.scheme() == "http") {
            true => Stop::Redirect(self.answer(target, state, &[("error", e.code), ("error_description", &e.text)])),
            false => Stop::Page(400, format!("The app sent a request {APP} cannot accept: {}.", e.text)),
        };
        let challenge = self.check_request(form).map_err(mistake)?;
        let site = client.id.starts_with("https://").then(|| Url::parse(&client.id).ok()?.host_str().map(str::to_owned)).flatten();
        let secret = random();
        let approval = {
            let mut s = self.state.lock().unwrap();
            s.next += 1;
            let approval = Approval { id: s.next, client: client.name.clone(), redirect: target.to_owned(), site, expires: now + APPROVAL_LIFE };
            s.pending.push(Pending { secret: hash(&secret), approval: approval.clone(), client, redirect: target.to_owned(), challenge, state: state.map(str::to_owned), allowed: None });
            approval
        };
        let id = approval.id;
        (self.ask)(approval).map_err(|e| {
            self.state.lock().unwrap().pending.retain(|p| p.approval.id != id);
            Stop::Page(503, e)
        })?;
        Ok(secret)
    }

    fn check_request(&self, form: &Form) -> Result<String, Refused> {
        if form.need("response_type")? != "code" {
            return Err(refused("unsupported_response_type", "response_type must be code"));
        }
        let challenge = form.need("code_challenge")?;
        if form.get("code_challenge_method") != Some("S256") {
            return Err(refused("invalid_request", "code_challenge_method must be S256"));
        }
        if BASE64_URL_SAFE_NO_PAD.decode(challenge).map(|c| c.len()) != Ok(32) {
            return Err(refused("invalid_request", "code_challenge is not a SHA-256 value"));
        }
        self.check_resource(form)?;
        Ok(challenge.to_owned())
    }

    /// Tokens are only ever issued for this server. Older clients leave `resource` out.
    fn check_resource(&self, form: &Form) -> Result<(), Refused> {
        let ours = Url::parse(&self.resource()).ok();
        match form.resources.iter().all(|r| Url::parse(r).ok() == ours) {
            true => Ok(()),
            false => Err(refused("invalid_target", format!("resource must be {}", self.resource()))),
        }
    }

    /// `iss` lets the client notice an answer from the wrong server (RFC 9207).
    fn answer(&self, target: &str, state: Option<&str>, params: &[(&str, &str)]) -> String {
        let origin = self.origin();
        let mut all = params.to_vec();
        all.extend(state.map(|s| ("state", s)));
        all.push(("iss", &origin));
        with_params(target, &all)
    }

    /// Requests the user has not answered, for a page that just loaded.
    pub fn approvals(&self, now: u64) -> Vec<Approval> {
        let mut state = self.state.lock().unwrap();
        state.expire(now);
        state.pending.iter().filter(|p| p.allowed.is_none() && p.approval.expires > now).map(|p| p.approval.clone()).collect()
    }

    pub fn decide(&self, id: u64, allow: bool, now: u64) -> Result<(), String> {
        let mut state = self.state.lock().unwrap();
        let open = state.pending.iter_mut().find(|p| p.approval.id == id && p.allowed.is_none() && p.approval.expires > now);
        open.ok_or("This request has expired. Start again from the app.")?.allowed = Some(allow);
        Ok(())
    }

    /// Asked repeatedly by the waiting page. The code is created when it is picked up, so its short
    /// life does not depend on how fast the browser asks.
    pub fn progress(&self, secret: &str, now: u64) -> Progress {
        let mut state = self.state.lock().unwrap();
        state.expire(now);
        let secret = hash(secret);
        let Some(at) = state.pending.iter().position(|p| same(&p.secret, &secret)) else { return Progress::Gone };
        if state.pending[at].allowed.is_none() && state.pending[at].approval.expires > now {
            return Progress::Waiting;
        }
        let p = state.pending.remove(at);
        let code = (p.allowed == Some(true)).then(random);
        if let Some(code) = &code {
            state.codes.push(Code { hash: hash(code), client: p.client, redirect: p.redirect.clone(), challenge: p.challenge, expires: now + CODE_LIFE, used: None });
        }
        drop(state);
        let why = if p.allowed.is_none() { "Nobody answered the request" } else { "The user did not allow it" };
        Progress::Done(match &code {
            Some(code) => self.answer(&p.redirect, p.state.as_deref(), &[("code", code)]),
            None => self.answer(&p.redirect, p.state.as_deref(), &[("error", "access_denied"), ("error_description", why)]),
        })
    }

    pub fn token(&self, form: &Form, now: u64) -> Result<Value, Refused> {
        let id = form.need("client_id")?;
        if !id.starts_with("https://") && self.registered(id).is_none() {
            return Err(refused("invalid_client", "This client_id is not known. Register again"));
        }
        self.check_resource(form)?;
        match form.need("grant_type")? {
            "authorization_code" => self.redeem(id, form, now),
            "refresh_token" => self.refresh(id, form, now),
            _ => Err(refused("unsupported_grant_type", "grant_type must be authorization_code or refresh_token")),
        }
    }

    fn redeem(&self, id: &str, form: &Form, now: u64) -> Result<Value, Refused> {
        let (code, verifier) = (hash(form.need("code")?), form.need("code_verifier")?);
        let audience = self.resource();
        let bad = |text: &str| Err(refused("invalid_grant", text));
        self.change(|s| {
            s.expire(now);
            let Some(code) = s.codes.iter_mut().find(|c| same(&c.hash, &code)) else { return bad("The code is unknown or has expired") };
            // The first attempt uses the code up, whether or not it succeeds.
            let grant = random()[..32].to_owned();
            if let Some(stolen) = code.used.replace(grant.clone()) {
                s.config.grants.retain(|g| g.id != stolen);
                return bad("The code was already used, so its tokens are revoked");
            }
            // Remembered as long as its first access token lives, to notice a replay.
            code.expires = now + ACCESS_LIFE;
            if code.client.id != id {
                return bad("The code belongs to another client");
            }
            if form.get("redirect_uri").is_some_and(|uri| uri != code.redirect) {
                return bad("redirect_uri differs from the authorization request");
            }
            let shape = (43..=128).contains(&verifier.len()) && verifier.bytes().all(|b| b.is_ascii_alphanumeric() || b"-._~".contains(&b));
            if !shape || !same(&BASE64_URL_SAFE_NO_PAD.encode(Sha256::digest(verifier)), &code.challenge) {
                return bad("code_verifier does not match");
            }
            let client = code.client.clone();
            match s.config.clients.iter_mut().find(|c| c.id == client.id) {
                Some(known) => *known = client.clone(),
                None => s.config.clients.push(client.clone()),
            }
            if s.config.grants.len() >= MAX_GRANTS {
                s.config.grants.remove(0);
            }
            s.config.grants.push(Grant { id: grant, client: client.id, audience, access: vec![], refresh: String::new(), expires: 0, used: None });
            Ok(s.config.grants.last_mut().expect("just added").issue(now))
        })
        .map_err(broken)?
    }

    fn refresh(&self, id: &str, form: &Form, now: u64) -> Result<Value, Refused> {
        let token = form.need("refresh_token")?;
        let audience = self.resource();
        let bad = |text: &str| Err(refused("invalid_grant", text));
        self.change(|s| {
            s.expire(now);
            let grants = &mut s.config.grants;
            let found = grant_id(token, "rt").and_then(|g| grants.iter().position(|x| x.id == g));
            let Some(at) = found else { return bad("The refresh token is unknown, expired or revoked") };
            if grants[at].client != id || grants[at].audience != audience {
                return bad("The refresh token belongs to another client or server");
            }
            // Only the newest token works. An older one means it was copied, so nobody keeps access.
            if !same(&grants[at].refresh, &hash(token)) {
                grants.remove(at);
                return bad("The refresh token was already used, so access is revoked");
            }
            Ok(grants[at].issue(now))
        })
        .map_err(broken)?
    }

    /// Revocation (RFC 7009). Unknown tokens succeed, as the standard asks.
    pub fn revoke(&self, form: &Form) -> Result<(), Refused> {
        let (token, client) = (form.need("token")?, form.need("client_id")?);
        let hashed = hash(token);
        let id = grant_id(token, "rt").or(grant_id(token, "at")).unwrap_or_default();
        self.change(|s| {
            let owns = |g: &Grant| g.id == id && (same(&g.refresh, &hashed) || g.access.iter().any(|a| same(&a.hash, &hashed)));
            match s.config.grants.iter().position(owns) {
                Some(at) if s.config.grants[at].client != client => Err(refused("invalid_client", "The token belongs to another client")),
                Some(at) => {
                    s.config.grants.remove(at);
                    Ok(())
                }
                None => Ok(()),
            }
        })
        .map_err(broken)?
    }

    /// Whether an `Authorization: Bearer` value opens the MCP endpoint.
    pub fn accepts(&self, token: &str, now: u64) -> bool {
        let (hashed, audience) = (hash(token), self.resource());
        let mut state = self.state.lock().unwrap();
        let id = grant_id(token, "at").unwrap_or_default();
        let Some(grant) = state.config.grants.iter_mut().find(|g| g.id == id && g.audience == audience) else { return false };
        if !grant.access.iter().any(|a| a.expires > now && same(&a.hash, &hashed)) {
            return false;
        }
        // Agents call many tools in a row, so the time of use is stored at most once a minute.
        let stale = grant.used.is_none_or(|t| now.saturating_sub(t) > MINUTE);
        if stale {
            grant.used = Some(now);
        }
        drop(state);
        if stale {
            let _ = self.change(|_| ());
        }
        true
    }

    pub fn connected(&self, now: u64) -> Vec<Connected> {
        let mut state = self.state.lock().unwrap();
        state.expire(now);
        let config = &state.config;
        let used = |id: &str| config.grants.iter().filter(|g| g.client == id).map(|g| g.used).max();
        config.clients.iter().filter_map(|c| Some(Connected { id: c.id.clone(), name: c.name.clone(), last_used: used(&c.id)? })).collect()
    }

    /// The registration stays, so the app can ask again without being set up from scratch.
    pub fn disconnect(&self, client: &str) -> Result<(), String> {
        self.change(|s| {
            s.config.grants.retain(|g| g.client != client);
            s.codes.retain(|c| c.client.id != client);
            s.pending.retain(|p| p.client.id != client);
        })
    }
}

impl State {
    fn expire(&mut self, now: u64) {
        // Kept a little longer, so the waiting page can still tell the app that nobody answered.
        self.pending.retain(|p| p.approval.expires + MINUTE > now);
        self.codes.retain(|c| c.expires > now);
        self.config.grants.retain(|g| g.expires > now);
    }
}

/// Tokens name their grant: `at_<grant>_<secret>` for access and `rt_…` for refresh.
fn grant_id<'a>(token: &'a str, kind: &str) -> Option<&'a str> {
    token.strip_prefix(kind)?.strip_prefix('_')?.split_once('_').map(|(id, _)| id)
}

impl Grant {
    fn issue(&mut self, now: u64) -> Value {
        let make = |kind: &str| format!("{kind}_{}_{}", self.id, random());
        let (access, refresh) = (make("at"), make("rt"));
        self.access.retain(|a| a.expires > now);
        // Requests already under way may still use the previous token.
        self.access.drain(..self.access.len().saturating_sub(2));
        self.access.push(Access { hash: hash(&access), expires: now + ACCESS_LIFE });
        self.refresh = hash(&refresh);
        self.expires = now + REFRESH_LIFE;
        json!({ "access_token": access, "token_type": "Bearer", "expires_in": ACCESS_LIFE / SECOND, "refresh_token": refresh, "scope": SCOPE })
    }
}

#[cfg(test)]
pub mod tests {
    use super::*;

    pub const VERIFIER: &str = "a-verifier-that-is-long-enough-for-pkce-0123456789";
    const T: u64 = 1_800_000_000_000;
    const BACK: &str = "http://127.0.0.1:5000/callback";

    fn auth(dir: &std::path::Path) -> Auth {
        Auth::new(dir.to_path_buf(), |_| Ok(()), || ())
    }
    fn form(pairs: &[(&str, &str)]) -> Form {
        Form::parse(url::form_urlencoded::Serializer::new(String::new()).extend_pairs(pairs).finish().as_bytes()).unwrap()
    }
    pub fn challenge() -> String {
        BASE64_URL_SAFE_NO_PAD.encode(Sha256::digest(VERIFIER))
    }
    fn register(auth: &Auth, redirect: &str) -> Client {
        let reply = auth.register(&json!({ "client_name": "Agent", "redirect_uris": [redirect] }), T).unwrap();
        auth.registered(reply["client_id"].as_str().unwrap()).unwrap()
    }
    fn ask<'a>(change: &[(&'a str, &'a str)], challenge: &'a str) -> Form {
        let mut all = vec![("response_type", "code"), ("redirect_uri", BACK), ("code_challenge", challenge), ("code_challenge_method", "S256"), ("state", "s&1"), ("resource", "http://127.0.0.1:23847/mcp")];
        for (key, value) in change {
            all.retain(|(k, _)| k != key);
            all.push((key, value));
        }
        form(&all)
    }
    fn params(url: &str) -> HashMap<String, String> {
        Url::parse(url).unwrap().query_pairs().into_owned().collect()
    }
    fn code(auth: &Auth, client: &Client) -> String {
        let secret = auth.authorize(client.clone(), &ask(&[], &challenge()), T).unwrap();
        assert!(matches!(auth.progress(&secret, T), Progress::Waiting));
        auth.decide(auth.approvals(T)[0].id, true, T).unwrap();
        let Progress::Done(url) = auth.progress(&secret, T) else { panic!("no answer") };
        assert!(matches!(auth.progress(&secret, T), Progress::Gone), "picked up once");
        let got = params(&url);
        assert_eq!((got["state"].as_str(), got["iss"].as_str()), ("s&1", "http://127.0.0.1:23847"));
        got["code"].clone()
    }
    fn redeem(auth: &Auth, client: &str, code: &str, change: &[(&str, &str)], at: u64) -> Result<Value, Refused> {
        let mut all = vec![("grant_type", "authorization_code"), ("client_id", client), ("code", code), ("code_verifier", VERIFIER), ("redirect_uri", BACK)];
        for (key, value) in change {
            all.retain(|(k, _)| k != key);
            all.push((key, value));
        }
        auth.token(&form(&all), at)
    }
    fn refresh(auth: &Auth, client: &str, tokens: &Value, at: u64) -> Result<Value, Refused> {
        auth.token(&form(&[("grant_type", "refresh_token"), ("client_id", client), ("refresh_token", tokens["refresh_token"].as_str().unwrap())]), at)
    }
    fn works(auth: &Auth, tokens: &Value, at: u64) -> bool {
        auth.accepts(tokens["access_token"].as_str().unwrap(), at)
    }
    fn signed_in(auth: &Auth) -> (Client, Value) {
        let client = register(auth, BACK);
        let tokens = redeem(auth, &client.id, &code(auth, &client), &[], T).unwrap();
        (client, tokens)
    }
    /// Goes through the whole sign-in and returns the tokens, for tests of the server.
    pub fn sign_in(auth: &Auth, at: u64) -> Value {
        let reply = auth.register(&json!({ "client_name": "Agent", "redirect_uris": [BACK] }), at).unwrap();
        let (id, challenge) = (reply["client_id"].as_str().unwrap(), challenge());
        let request = form(&[("response_type", "code"), ("redirect_uri", BACK), ("code_challenge", &challenge), ("code_challenge_method", "S256")]);
        let secret = auth.authorize(auth.registered(id).unwrap(), &request, at).unwrap();
        auth.decide(auth.approvals(at)[0].id, true, at).unwrap();
        let Progress::Done(url) = auth.progress(&secret, at) else { panic!("no answer") };
        redeem(auth, id, &params(&url)["code"], &[], at).unwrap()
    }

    #[test]
    fn signs_in_survives_a_restart_and_stores_no_secret() {
        let dir = tempfile::tempdir().unwrap();
        let first = auth(dir.path());
        let (client, tokens) = signed_in(&first);
        assert_eq!(first.connected(T), [Connected { id: client.id.clone(), name: "Agent".into(), last_used: None }]);
        assert!(works(&first, &tokens, T));
        let stored = std::fs::read_to_string(dir.path().join("mcp.json")).unwrap();
        for key in ["access_token", "refresh_token"] {
            let secret = tokens[key].as_str().unwrap();
            assert!(!stored.contains(secret) && !stored.contains(secret.rsplit('_').next().unwrap()));
        }
        let second = auth(dir.path());
        assert!(works(&second, &tokens, T) && second.connected(T)[0].last_used == Some(T));
        assert!(!works(&second, &tokens, T + ACCESS_LIFE), "access tokens expire");
        let later = refresh(&second, &client.id, &tokens, T + ACCESS_LIFE).unwrap();
        assert!(works(&second, &later, T + ACCESS_LIFE));
        assert!(refresh(&second, &client.id, &later, T + ACCESS_LIFE + REFRESH_LIFE).is_err(), "unused grants expire");
        for wrong in ["", "at__", "at_x_y", tokens["refresh_token"].as_str().unwrap()] {
            assert!(!second.accepts(wrong, T));
        }
    }

    #[test]
    fn nothing_happens_without_an_answer_in_canvas() {
        let dir = tempfile::tempdir().unwrap();
        let auth = auth(dir.path());
        let client = register(&auth, BACK);
        let start = || auth.authorize(client.clone(), &ask(&[], &challenge()), T).unwrap();
        let denied = start();
        auth.decide(auth.approvals(T)[0].id, false, T).unwrap();
        let Progress::Done(url) = auth.progress(&denied, T) else { panic!() };
        assert_eq!((params(&url)["error"].as_str(), params(&url).contains_key("code")), ("access_denied", false));
        let ignored = start();
        let id = auth.approvals(T)[0].id;
        assert!(auth.approvals(T + APPROVAL_LIFE).is_empty());
        assert!(auth.decide(id, true, T + APPROVAL_LIFE).unwrap_err().contains("expired"));
        let Progress::Done(url) = auth.progress(&ignored, T + APPROVAL_LIFE) else { panic!() };
        assert_eq!(params(&url)["error"], "access_denied");
        assert!(auth.decide(999, true, T).is_err());
        assert!(matches!(auth.progress("guess", T), Progress::Gone));
    }

    #[test]
    fn codes_work_once_for_one_client_with_the_right_verifier() {
        let dir = tempfile::tempdir().unwrap();
        let auth = auth(dir.path());
        let client = register(&auth, BACK);
        let other = register(&auth, BACK);
        let wrong = "b".repeat(50);
        for change in [("code_verifier", wrong.as_str()), ("code_verifier", "short"), ("client_id", &other.id), ("redirect_uri", "http://127.0.0.1:5001/callback")] {
            let code = code(&auth, &client);
            assert_eq!(redeem(&auth, &client.id, &code, &[change], T).unwrap_err().code, "invalid_grant", "{change:?}");
            assert_eq!(redeem(&auth, &client.id, &code, &[], T).unwrap_err().code, "invalid_grant", "a failed try uses the code up");
        }
        let late = code(&auth, &client);
        assert_eq!(redeem(&auth, &client.id, &late, &[], T + CODE_LIFE).unwrap_err().code, "invalid_grant");
        assert_eq!(redeem(&auth, &client.id, "x", &[("resource", "http://127.0.0.1:1/mcp")], T).unwrap_err().code, "invalid_target");
        assert_eq!(redeem(&auth, "stranger", "x", &[], T).unwrap_err().status, 401);
        let code = code(&auth, &client);
        let tokens = redeem(&auth, &client.id, &code, &[], T).unwrap();
        assert!(works(&auth, &tokens, T));
        assert!(redeem(&auth, &client.id, &code, &[], T).is_err());
        assert!(!works(&auth, &tokens, T), "a replayed code revokes the tokens it gave out");
    }

    #[test]
    fn a_reused_refresh_token_ends_access() {
        let dir = tempfile::tempdir().unwrap();
        let auth = auth(dir.path());
        let (client, first) = signed_in(&auth);
        let other = register(&auth, BACK);
        assert!(refresh(&auth, &other.id, &first, T).is_err());
        let second = refresh(&auth, &client.id, &first, T).unwrap();
        assert!(works(&auth, &second, T));
        assert!(refresh(&auth, &client.id, &first, T).unwrap_err().text.contains("already used"));
        assert!(!works(&auth, &second, T) && refresh(&auth, &client.id, &second, T).is_err());
        assert!(auth.connected(T).is_empty());
    }

    #[test]
    fn revoking_disconnecting_and_moving_end_access() {
        let dir = tempfile::tempdir().unwrap();
        let auth = auth(dir.path());
        for key in ["access_token", "refresh_token"] {
            let (client, tokens) = signed_in(&auth);
            let token = tokens[key].as_str().unwrap();
            assert!(auth.revoke(&form(&[("token", token), ("client_id", "other")])).is_err() && works(&auth, &tokens, T));
            auth.revoke(&form(&[("token", token), ("client_id", &client.id)])).unwrap();
            assert!(!works(&auth, &tokens, T));
        }
        auth.revoke(&form(&[("token", "unknown"), ("client_id", "x")])).unwrap();
        let (client, tokens) = signed_in(&auth);
        auth.disconnect(&client.id).unwrap();
        assert!(!works(&auth, &tokens, T) && refresh(&auth, &client.id, &tokens, T).is_err());
        assert!(auth.registered(&client.id).is_some(), "it can ask again");
        let (_, tokens) = signed_in(&auth);
        // A token for another address is refused even if its grant is still stored.
        auth.state.lock().unwrap().config.port = 4000;
        assert!(!works(&auth, &tokens, T));
        auth.state.lock().unwrap().config.port = 23847;
        assert!(works(&auth, &tokens, T));
        auth.set_port(4000).unwrap();
        assert!(auth.connected(T).is_empty());
    }

    #[test]
    fn refuses_bad_requests_before_asking_anyone() {
        let dir = tempfile::tempdir().unwrap();
        let auth = auth(dir.path());
        let (local, remote) = (register(&auth, BACK), register(&auth, "https://example.com/cb"));
        let good = challenge();
        for (change, error) in [
            (("response_type", "token"), "unsupported_response_type"),
            (("code_challenge", ""), "invalid_request"),
            (("code_challenge", "abc"), "invalid_request"),
            (("code_challenge_method", "plain"), "invalid_request"),
            (("resource", "https://example.com/mcp"), "invalid_target"),
        ] {
            let Err(Stop::Redirect(url)) = auth.authorize(local.clone(), &ask(&[change], &good), T) else { panic!("{change:?}") };
            assert!(url.starts_with(BACK) && params(&url)["error"] == error && params(&url)["state"] == "s&1");
            assert!(matches!(auth.authorize(remote.clone(), &ask(&[change, ("redirect_uri", "https://example.com/cb")], &good), T), Err(Stop::Page(..))));
        }
        for bad in ["", "https://evil.example/cb", "http://127.0.0.1:5000/other", "http://localhost:5000/callback", "http://127.0.0.1:5000@evil.example/callback"] {
            assert!(matches!(auth.authorize(local.clone(), &ask(&[("redirect_uri", bad)], &good), T), Err(Stop::Page(..))), "{bad}");
        }
        assert!(auth.approvals(T).is_empty());
        assert!(auth.authorize(local, &ask(&[("redirect_uri", "http://127.0.0.1:61234/callback")], &good), T).is_ok(), "any port on this computer");
        assert!(Form::parse(b"state=a&state=b").is_err());
    }

    #[test]
    fn matches_redirects_exactly_except_for_loopback_ports() {
        for (registered, asked, ok) in [
            ("http://localhost/cb", "http://localhost:4000/cb", true),
            ("http://[::1]:1/cb", "http://[::1]:2/cb", true),
            ("http://localhost/cb", "http://127.0.0.1:4000/cb", false),
            ("http://localhost/cb?a=1", "http://localhost:1/cb?a=2", false),
            ("https://a.example/cb", "https://a.example/cb", true),
            ("https://a.example/cb", "https://a.example:444/cb", false),
            ("https://a.example/cb", "https://a.example/cb/", false),
            ("https://localhost/cb", "https://localhost:4000/cb", false),
            ("http://a.example/cb", "http://a.example/cb", false),
            ("app://callback", "app://callback", false),
            ("https://a.example/cb#x", "https://a.example/cb#x", false),
        ] {
            assert_eq!(redirect_matches(registered, asked), ok, "{registered} {asked}");
        }
    }

    #[test]
    fn limits_and_cleans_what_strangers_send() {
        let dir = tempfile::tempdir().unwrap();
        let auth = auth(dir.path());
        assert_eq!(auth.register(&json!({ "redirect_uris": ["javascript:alert(1)", "http://example.com/"] }), T).unwrap_err().code, "invalid_redirect_uri");
        assert_eq!(clean("  Good\u{202e}\u{200b} \n\t app\0 "), "Good app");
        assert_eq!(clean(&"x".repeat(500)).len(), 60);
        assert!((0..30).filter(|_| auth.register(&json!({ "redirect_uris": [BACK] }), T).is_ok()).count() < 20);
        assert!(auth.register(&json!({ "redirect_uris": [BACK] }), T + MINUTE).is_ok());
        assert_eq!((0..30).filter(|_| auth.may_sign_in(T)).count(), 10);
    }

    #[test]
    fn allows_only_a_few_open_requests() {
        let dir = tempfile::tempdir().unwrap();
        let auth = auth(dir.path());
        let client = register(&auth, BACK);
        for _ in 0..MAX_PENDING {
            assert!(auth.may_sign_in(T));
            auth.authorize(client.clone(), &ask(&[], &challenge()), T).unwrap();
        }
        assert!(!auth.may_sign_in(T));
        auth.decide(auth.approvals(T)[0].id, false, T).unwrap();
        assert!(auth.may_sign_in(T));
    }

    #[test]
    fn a_closed_canvas_cannot_leave_a_request_behind() {
        let dir = tempfile::tempdir().unwrap();
        let auth = Auth::new(dir.path().to_path_buf(), |_| Err("no window".into()), || ());
        let client = register(&auth, BACK);
        assert!(matches!(auth.authorize(client, &ask(&[], &challenge()), T), Err(Stop::Page(503, _))));
        assert!(auth.approvals(T).is_empty());
    }
}
