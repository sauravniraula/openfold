//! Signing in through the browser (RFC 8628, as the device authorization of Better Auth answers it), and where the
//! session is kept: in the keychain of the system, never in the page, a log or the state of the sync.

use super::client::{self, Failure};
use crate::{files, Reply};
use reqwest::header::HeaderMap;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::PathBuf;
use std::time::{Duration, Instant};
use url::Url;

const CLIENT: &str = "openpleat-desktop";
const GRANT: &str = "urn:ietf:params:oauth:grant-type:device_code";
const ITEM: &str = "cloud-session";

#[derive(Serialize, Deserialize, Clone, PartialEq, Debug)]
pub struct Session {
    /// The token belongs to this server and is never sent to another one.
    pub server: String,
    pub user: String,
    pub token: String,
}

pub enum Place {
    /// `file` is for a Linux without a secret service.
    Keychain { service: String, file: PathBuf },
    /// Tests must not touch the keychain of the person.
    #[cfg_attr(not(debug_assertions), allow(dead_code))]
    File(PathBuf),
}

/// Runs on a thread of its own, because the Linux store waits for answers in a way an async task may not.
fn apart<T: Send>(f: impl FnOnce() -> T + Send) -> T {
    std::thread::scope(|s| s.spawn(f).join().expect("the keychain could not be asked"))
}

fn entry(service: &str) -> keyring::Result<keyring::Entry> {
    keyring::Entry::new(service, ITEM)
}

impl Place {
    fn file(&self) -> Option<&PathBuf> {
        match self {
            Place::File(file) => Some(file),
            Place::Keychain { file, .. } => cfg!(target_os = "linux").then_some(file),
        }
    }

    pub fn load(&self) -> Reply<Option<Session>> {
        let text = match self.file().and_then(|f| std::fs::read_to_string(f).ok()) {
            Some(text) => Some(text),
            None => match self {
                Place::File(_) => None,
                Place::Keychain { service, .. } => match apart(|| entry(service)?.get_password()) {
                    Ok(text) => Some(text),
                    Err(keyring::Error::NoEntry) => None,
                    Err(_) if cfg!(target_os = "linux") => None,
                    Err(e) => return Err(format!("Your sign-in could not be read from the keychain. {e}")),
                },
            },
        };
        // What cannot be understood is of no use, so the person signs in again.
        Ok(text.and_then(|t| serde_json::from_str(&t).ok()))
    }

    pub fn save(&self, session: &Session) -> Reply<()> {
        let text = serde_json::to_string(session).map_err(|e| e.to_string())?;
        if let Place::Keychain { service, .. } = self {
            match apart(|| entry(service)?.set_password(&text)) {
                Ok(()) => return Ok(()),
                Err(_) if cfg!(target_os = "linux") => {}
                Err(e) => return Err(format!("Your sign-in could not be kept in the keychain. {e}")),
            }
        }
        let Some(file) = self.file() else { return Ok(()) };
        files::write_private(file, text.as_bytes()).map_err(|e| format!("Your sign-in could not be kept. {}", files::explain(&e)))
    }

    pub fn clear(&self) {
        if let Some(file) = self.file() {
            let _ = std::fs::remove_file(file);
        }
        if let Place::Keychain { service, .. } = self {
            let _ = apart(|| entry(service)?.delete_credential());
        }
    }
}

#[derive(Deserialize)]
struct Answer {
    device_code: String,
    user_code: String,
    verification_uri: String,
    verification_uri_complete: Option<String>,
    expires_in: Option<u64>,
    interval: Option<u64>,
}

/// A sign-in that waits for the person in the browser.
pub struct Asked {
    device: String,
    pub code: String,
    pub link: String,
    expires: u64,
    interval: u64,
}

async fn post(http: &reqwest::Client, server: &Url, path: &str, body: Value) -> Result<(HeaderMap, Result<Value, String>), Failure> {
    let mut url = server.clone();
    url.set_path(path);
    url.set_query(None);
    let reply = http.post(url).header("content-type", "application/json").timeout(Duration::from_secs(20)).body(body.to_string()).send().await.map_err(|_| Failure::Offline)?;
    let (status, headers) = (reply.status(), reply.headers().clone());
    let body: Value = serde_json::from_slice(&client::read(reply, 64 * 1024).await?).map_err(|_| Failure::Offline)?;
    // Without a code, a 400 is a mistake of this app, and asking on would not help. Anything else may pass.
    let code = || body["error"].as_str().unwrap_or(if status.as_u16() == 400 { "invalid_request" } else { "" }).to_owned();
    Ok((headers, if status.is_success() { Ok(body) } else { Err(code()) }))
}

const UNREACHABLE: &str = "The cloud can’t be reached. Check your connection and try again.";

pub async fn ask(http: &reqwest::Client, server: &Url) -> Reply<Asked> {
    let (_, answer) = post(http, server, "/api/auth/device/code", json!({ "client_id": CLIENT })).await.map_err(|_| UNREACHABLE)?;
    let answer = answer.map_err(|code| match code.as_str() {
        "invalid_client" => "The cloud does not know this version of the app. Update it and try again.",
        _ => "The cloud can’t take a sign-in right now. Try again in a few minutes.",
    })?;
    let answer: Answer = serde_json::from_value(answer).map_err(|_| UNREACHABLE)?;
    let link = answer.verification_uri_complete.unwrap_or(answer.verification_uri);
    // The browser opens it, so it has to be a page of the server and nothing else.
    if !Url::parse(&link).is_ok_and(|l| l.origin() == server.origin()) {
        return Err("The cloud named a sign-in page on another site, so it was not opened.".into());
    }
    Ok(Asked { device: answer.device_code, code: answer.user_code, link, expires: answer.expires_in.unwrap_or(1800).min(3600), interval: answer.interval.unwrap_or(5).clamp(1, 60) })
}

/// Asks until the person has answered in the browser, and returns the token. `second` is shorter in tests.
pub async fn wait(http: &reqwest::Client, server: &Url, asked: &Asked, second: Duration) -> Reply<String> {
    const EXPIRED: &str = "The code has expired. Sign in again to get a new one.";
    let end = Instant::now() + second * asked.expires as u32;
    let mut interval = asked.interval;
    loop {
        tokio::time::sleep(second * interval as u32).await;
        if Instant::now() >= end {
            return Err(EXPIRED.into());
        }
        let body = json!({ "grant_type": GRANT, "device_code": asked.device, "client_id": CLIENT });
        // A lost connection may come back while the code is still good.
        let Ok((headers, answer)) = post(http, server, "/api/auth/device/token", body).await else { continue };
        match answer {
            Ok(body) => {
                // The signed form works whether or not the server insists on it.
                let signed = headers.get("set-auth-token").and_then(|v| v.to_str().ok());
                let token = signed.or(body["access_token"].as_str()).filter(|t| !t.is_empty());
                return token.map(Into::into).ok_or("The cloud did not finish the sign-in. Try again.".into());
            }
            Err(code) => match code.as_str() {
                "authorization_pending" => {}
                "slow_down" => interval += 5,
                "access_denied" => return Err("The sign-in was refused in the browser.".into()),
                "expired_token" => return Err(EXPIRED.into()),
                "invalid_grant" | "invalid_client" | "invalid_request" => return Err("The sign-in is no longer valid. Try again.".into()),
                // A fault of the server, which may pass.
                _ => {}
            },
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_session_in_a_file_is_private_and_can_be_forgotten() {
        let dir = tempfile::tempdir().unwrap();
        let place = Place::File(dir.path().join("deep/session"));
        assert_eq!(place.load(), Ok(None));
        let session = Session { server: "https://a".into(), user: "u".into(), token: "secret".into() };
        place.save(&session).unwrap();
        assert_eq!(place.load(), Ok(Some(session)));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(dir.path().join("deep/session")).unwrap().permissions().mode() & 0o777, 0o600);
        }
        std::fs::write(dir.path().join("deep/session"), "{").unwrap();
        assert_eq!(place.load(), Ok(None));
        place.clear();
        assert!(!dir.path().join("deep/session").exists());
    }
}
