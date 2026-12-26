//! Requests to the cloud service. `src/shared/cloud.ts` and `docs/cloud/PLAN.md` are the contract.

use crate::Reply;
use reqwest::{redirect, Method, RequestBuilder, Response, StatusCode};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::time::Duration;
use url::{Host, Url};

/// Where the service is. Only a build that is given an address offers to sign in: whoever owned a made-up one would get the sessions.
const SERVER: Option<&str> = option_env!("OPENPLEAT_CLOUD_URL");

/// As in `src/shared/cloud.ts`.
pub const MAX_DOCUMENT: u64 = 25 * 1024 * 1024;
pub const MAX_FILE: u64 = 95 * 1024 * 1024;
/// A list of a thousand files is far smaller.
const MAX_ANSWER: u64 = 16 * 1024 * 1024;

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct User {
    pub id: String,
    pub name: String,
    pub email: String,
    pub image: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Workspace {
    pub id: String,
    pub name: String,
    pub role: String,
}

#[derive(Deserialize, Clone, Debug)]
pub struct Me {
    pub user: User,
    pub workspaces: Vec<Workspace>,
}

/// The fields of `CloudFile` that sync needs.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct CloudFile {
    pub id: String,
    pub workspace: String,
    pub parent: Option<String>,
    pub name: String,
    pub kind: String,
    pub size: u64,
    pub version: Option<String>,
    pub seq: u64,
    pub deleted: bool,
}

impl CloudFile {
    pub fn folder(&self) -> bool {
        self.kind == "folder"
    }
}

#[derive(Deserialize)]
pub struct Changes {
    pub files: Vec<CloudFile>,
    pub seq: u64,
    pub more: bool,
}

#[derive(Debug)]
pub enum Failure {
    /// The session has ended.
    SignedOut,
    /// Nobody answered, or something else did, such as the sign-in page of a hotel network.
    Offline,
    /// The service said no. The code is an `ErrorCode`, the message is for people, the file is what is there now.
    Refused { code: String, message: String, file: Option<Box<CloudFile>> },
}

/// Debug builds can use another server, also one on this computer.
pub fn server() -> Reply<Url> {
    #[cfg(debug_assertions)]
    let other = std::env::var("OPENPLEAT_CLOUD_URL").ok();
    #[cfg(not(debug_assertions))]
    let other = None::<String>;
    address(other.as_deref().or(SERVER).ok_or("This version has no cloud to sign in to.")?, cfg!(debug_assertions))
}

fn address(text: &str, local: bool) -> Reply<Url> {
    let url = Url::parse(text).map_err(|e| format!("The address of the cloud is not valid: {e}"))?;
    if url.scheme() == "https" && url.has_host() || local && url.scheme() == "http" && on_this_computer(&url) {
        Ok(url)
    } else {
        Err("The address of the cloud has to start with https.".into())
    }
}

fn on_this_computer(url: &Url) -> bool {
    match url.host() {
        Some(Host::Domain(name)) => name == "localhost",
        Some(Host::Ipv4(ip)) => ip.is_loopback(),
        Some(Host::Ipv6(ip)) => ip.is_loopback(),
        None => false,
    }
}

/// Follows no redirects, so the session can't be carried to another address.
pub fn http(server: &Url) -> Reply<reqwest::Client> {
    // The person finds this in the list of sessions.
    let system = match std::env::consts::OS { "macos" => "macOS", "windows" => "Windows", _ => "Linux" };
    let mut http = reqwest::Client::builder().user_agent(format!("Openpleat/{} ({system})", env!("CARGO_PKG_VERSION"))).redirect(redirect::Policy::none()).connect_timeout(Duration::from_secs(15));
    if on_this_computer(server) {
        http = http.no_proxy();
    } else {
        http = http.https_only(true);
    }
    http.build().map_err(|e| e.to_string())
}

/// Long enough for a slow connection, but no request hangs for ever.
fn patience(size: u64) -> Duration {
    Duration::from_secs(30 + size / 30_000)
}

/// The body, as long as it is not larger than `limit`.
pub async fn read(mut reply: Response, limit: u64) -> Result<Vec<u8>, Failure> {
    let mut body = Vec::new();
    while let Some(chunk) = reply.chunk().await.map_err(|_| Failure::Offline)? {
        body.extend_from_slice(&chunk);
        if body.len() as u64 > limit {
            return Err(Failure::Refused { code: "too-large".into(), message: "The answer of the server is too large.".into(), file: None });
        }
    }
    Ok(body)
}

pub struct Client {
    http: reqwest::Client,
    server: Url,
    token: String,
}

impl Client {
    pub fn new(server: &Url, token: &str) -> Reply<Client> {
        Ok(Client { http: http(server)?, server: server.clone(), token: token.into() })
    }

    /// Ids come from the server, so they go in as single parts of the path.
    fn request(&self, method: Method, path: &[&str], query: &[(&str, &str)]) -> RequestBuilder {
        let mut url = self.server.clone();
        if let Ok(mut parts) = url.path_segments_mut() {
            parts.clear().extend(path);
        }
        url.set_query(None);
        if !query.is_empty() {
            url.query_pairs_mut().extend_pairs(query);
        }
        self.http.request(method, url).bearer_auth(&self.token)
    }

    async fn send(&self, request: RequestBuilder, size: u64) -> Result<Response, Failure> {
        #[derive(Deserialize)]
        struct Problem {
            error: Reason,
            file: Option<Box<CloudFile>>,
        }
        #[derive(Deserialize)]
        struct Reason {
            code: String,
            message: String,
        }
        let reply = request.timeout(patience(size)).send().await.map_err(|_| Failure::Offline)?;
        if reply.status().is_success() {
            return Ok(reply);
        }
        if reply.status() == StatusCode::UNAUTHORIZED {
            return Err(Failure::SignedOut);
        }
        let body = read(reply, MAX_ANSWER).await?;
        let Problem { error, file } = serde_json::from_slice(&body).map_err(|_| Failure::Offline)?;
        Err(Failure::Refused { code: error.code, message: error.message, file })
    }

    async fn json<T: DeserializeOwned>(&self, request: RequestBuilder, size: u64) -> Result<T, Failure> {
        let body = read(self.send(request, size).await?, MAX_ANSWER).await?;
        serde_json::from_slice(&body).map_err(|_| Failure::Offline)
    }

    pub async fn me(&self) -> Result<Me, Failure> {
        self.json(self.request(Method::GET, &["api", "v1", "me"], &[]), 0).await
    }

    pub async fn changes(&self, workspace: &str, since: u64) -> Result<Changes, Failure> {
        self.json(self.request(Method::GET, &["api", "v1", "w", workspace, "changes"], &[("since", &since.to_string())]), MAX_ANSWER).await
    }

    /// The content and its version, which can be newer than the one in the list.
    pub async fn content(&self, workspace: &str, id: &str, size: u64) -> Result<(Vec<u8>, String), Failure> {
        let reply = self.send(self.request(Method::GET, &["api", "v1", "w", workspace, "files", id, "content"], &[]), size).await?;
        // Whatever sits in between may mark it as weak.
        let tag = reply.headers().get("etag").and_then(|v| v.to_str().ok()).map(|v| v.trim_start_matches("W/").trim_matches('"').to_owned());
        let tag = tag.ok_or(Failure::Offline)?;
        Ok((read(reply, MAX_FILE).await?, tag))
    }

    /// `data` is None for a folder.
    pub async fn create(&self, workspace: &str, name: &str, parent: Option<&str>, data: Option<Vec<u8>>) -> Result<CloudFile, Failure> {
        let mut query = vec![("name", name)];
        query.extend(parent.map(|p| ("parent", p)));
        if data.is_none() {
            query.push(("folder", "1"));
        }
        let data = data.unwrap_or_default();
        let size = data.len() as u64;
        self.json(self.request(Method::POST, &["api", "v1", "w", workspace, "files"], &query).header("content-type", "application/octet-stream").body(data), size).await
    }

    pub async fn put(&self, workspace: &str, id: &str, version: &str, data: Vec<u8>) -> Result<CloudFile, Failure> {
        let size = data.len() as u64;
        let request = self.request(Method::PUT, &["api", "v1", "w", workspace, "files", id, "content"], &[]);
        self.json(request.header("if-match", format!("\"{version}\"")).header("content-type", "application/octet-stream").body(data), size).await
    }

    /// Renames, moves or both. The parent None is the top of the workspace.
    pub async fn rename(&self, workspace: &str, id: &str, name: Option<&str>, parent: Option<Option<&str>>) -> Result<CloudFile, Failure> {
        let mut change = json!({});
        if let Some(name) = name {
            change["name"] = name.into();
        }
        if let Some(parent) = parent {
            change["parent"] = parent.map_or(Value::Null, Into::into);
        }
        self.json(self.request(Method::PATCH, &["api", "v1", "w", workspace, "files", id], &[]).header("content-type", "application/json").body(change.to_string()), 0).await
    }

    /// `version` is what was seen last, or None for a folder. A file that was changed since stays, which is a conflict.
    pub async fn delete(&self, workspace: &str, id: &str, version: Option<&str>) -> Result<(), Failure> {
        let mut request = self.request(Method::DELETE, &["api", "v1", "w", workspace, "files", id], &[]);
        if let Some(version) = version {
            request = request.header("if-match", format!("\"{version}\""));
        }
        match self.send(request, 0).await {
            Err(Failure::Refused { code, .. }) if code == "not-found" => Ok(()),
            r => r.map(drop),
        }
    }

    /// Ends the session on the server.
    pub async fn sign_out(&self) -> Result<(), Failure> {
        let request = self.request(Method::POST, &["api", "auth", "sign-out"], &[]).header("content-type", "application/json").body("{}");
        // The person waits for this one.
        request.timeout(Duration::from_secs(8)).send().await.map(drop).map_err(|_| Failure::Offline)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn talks_only_to_a_safe_address() {
        assert!(address("https://app.example.com", false).is_ok());
        for local in ["http://localhost:8787", "http://127.0.0.1:1", "http://[::1]:1"] {
            assert!(address(local, true).is_ok() && address(local, false).is_err(), "{local}");
        }
        for bad in ["http://example.com", "http://localhost.example.com", "ftp://localhost", "openpleat.com", ""] {
            assert!(address(bad, true).is_err(), "{bad}");
        }
    }

    #[test]
    fn ids_stay_one_part_of_the_path() {
        let client = Client::new(&Url::parse("http://localhost:1/x?y").unwrap(), "t").unwrap();
        let url = client.request(Method::GET, &["api", "w", "a/../b?c#d"], &[("name", "ü &.md")]).build().unwrap().url().to_string();
        assert_eq!(url, "http://localhost:1/api/w/a%2F..%2Fb%3Fc%23d?name=%C3%BC+%26.md");
    }
}
