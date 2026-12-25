//! Downloads a client ID metadata document (draft-ietf-oauth-client-id-metadata-document-00).
//! Any web page can make this app fetch such an address, so it must not reach private networks.

use super::oauth::{describe, Client};
use super::APP;
use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use reqwest::header::CACHE_CONTROL;
use serde_json::Value;
use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use url::{Host, Url};

/// The draft recommends 5 KB. This leaves room for clients with many redirect addresses.
const MAX_BYTES: usize = 10 * 1024;
const MAX_AGE: u64 = 24 * 60 * 60;

pub struct Documents {
    http: reqwest::Client,
    cache: Mutex<HashMap<String, (Client, u64)>>,
}

/// Resolves names to public addresses only. The connection uses exactly these addresses, so a
/// name cannot point somewhere else between the check and the request.
struct PublicOnly;

impl Resolve for PublicOnly {
    fn resolve(&self, name: Name) -> Resolving {
        Box::pin(async move {
            let found: Vec<SocketAddr> = tokio::net::lookup_host((name.as_str(), 0)).await?.filter(|a| is_public(a.ip())).collect();
            if found.is_empty() {
                return Err("the address is not on the public internet".into());
            }
            Ok(Box::new(found.into_iter()) as Addrs)
        })
    }
}

fn is_public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => is_public_v4(ip),
        IpAddr::V6(ip) => is_public_v6(ip),
    }
}

fn is_public_v4(ip: Ipv4Addr) -> bool {
    let [a, b, c, _] = ip.octets();
    let special = ip.is_private() || ip.is_loopback() || ip.is_link_local() || ip.is_documentation() || ip.is_multicast();
    let reserved = a == 0 || a >= 240 || (a == 100 && (64..128).contains(&b)) || (a == 192 && b == 0 && c == 0) || (a == 198 && (b == 18 || b == 19));
    !special && !reserved
}

fn is_public_v6(ip: Ipv6Addr) -> bool {
    let s = ip.segments();
    let embedded = Ipv4Addr::new((s[6] >> 8) as u8, s[6] as u8, (s[7] >> 8) as u8, s[7] as u8);
    if s[..6] == [0x64, 0xff9b, 0, 0, 0, 0] {
        return is_public_v4(embedded); // IPv4 reached through NAT64.
    }
    // Global unicast, without the tunnels and special ranges that can hide another address.
    (s[0] & 0xe000) == 0x2000 && s[0] != 0x2002 && !(s[0] == 0x2001 && (s[1] < 0x200 || s[1] == 0xdb8)) && s[0] != 0x3fff
}

/// The draft's rules for a client ID that is a URL.
fn check_id(id: &str) -> Result<Url, String> {
    let bad = || format!("The app identifies itself with an address {APP} cannot accept.");
    // Comparing with the normalised form also rejects dot segments and other ambiguous spellings.
    let url = Url::parse(id).ok().filter(|u| u.as_str() == id && id.len() <= 2048).ok_or_else(bad)?;
    let plain = url.username().is_empty() && url.password().is_none() && url.fragment().is_none();
    let named = matches!(url.host(), Some(Host::Domain(_)));
    (url.scheme() == "https" && plain && named && url.path() != "/").then_some(url).ok_or_else(bad)
}

fn read(id: &str, body: &[u8], now: u64) -> Result<Client, String> {
    let bad = |why: &str| format!("The app’s description at {id} is not valid: {why}.");
    let document: Value = serde_json::from_slice(body).map_err(|_| bad("it is not JSON"))?;
    if document["client_id"].as_str() != Some(id) {
        return Err(bad("it describes another app"));
    }
    if document["client_name"].as_str().is_none_or(|n| n.trim().is_empty()) {
        return Err(bad("it has no name"));
    }
    let method = document["token_endpoint_auth_method"].as_str().unwrap_or("none");
    if method != "none" || document.get("client_secret").is_some() {
        return Err(bad("it asks for a kind of client authentication that is not supported"));
    }
    describe(id.to_owned(), &document, now).map_err(|e| bad(&e.text))
}

/// How long the answer may be reused, in seconds.
fn max_age(header: &str) -> u64 {
    let parts: Vec<String> = header.split(',').map(|p| p.trim().to_ascii_lowercase()).collect();
    if parts.iter().any(|p| p == "no-store" || p.starts_with("no-cache")) {
        return 0;
    }
    parts.iter().find_map(|p| p.strip_prefix("max-age=")?.trim_matches('"').parse().ok()).unwrap_or(0).min(MAX_AGE)
}

impl Documents {
    pub fn new() -> Documents {
        // A proxy would look names up itself and undo the address check, so none is used.
        let http = reqwest::Client::builder().dns_resolver(Arc::new(PublicOnly)).redirect(reqwest::redirect::Policy::none()).no_proxy().https_only(true).timeout(Duration::from_secs(8)).build();
        Documents { http: http.expect("the HTTP client starts"), cache: Mutex::default() }
    }

    pub async fn get(&self, id: &str, now: u64) -> Result<Client, String> {
        let url = check_id(id)?;
        if let Some((client, _)) = self.cache.lock().unwrap().get(id).filter(|(_, until)| *until > now) {
            return Ok(client.clone());
        }
        let failed = |why: String| format!("{APP} could not check the app at {id}: {why}.");
        let mut reply = self.http.get(url).header("accept", "application/json").send().await.map_err(|e| failed(cause(&e)))?;
        if reply.status() != 200 {
            return Err(failed(format!("the site answered {}", reply.status().as_u16())));
        }
        let age = reply.headers().get(CACHE_CONTROL).and_then(|v| v.to_str().ok()).map_or(0, max_age);
        let mut body = Vec::new();
        while let Some(chunk) = reply.chunk().await.map_err(|e| failed(cause(&e)))? {
            body.extend_from_slice(&chunk);
            if body.len() > MAX_BYTES {
                return Err(failed("the answer is too large".into()));
            }
        }
        let client = read(id, &body, now)?;
        if age > 0 {
            let mut cache = self.cache.lock().unwrap();
            cache.retain(|_, (_, until)| *until > now);
            if cache.len() < 50 {
                cache.insert(id.to_owned(), (client.clone(), now + age * 1000));
            }
        }
        Ok(client)
    }
}

/// The innermost error, which is the one that says what went wrong.
fn cause(error: &dyn std::error::Error) -> String {
    let mut error = error;
    while let Some(source) = error.source() {
        error = source;
    }
    error.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const ID: &str = "https://app.example.com/client.json";

    #[test]
    fn reaches_public_addresses_only() {
        for ip in ["127.0.0.1", "10.0.0.1", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "198.18.0.1", "224.0.0.1", "255.255.255.255",
            "::1", "::", "::ffff:127.0.0.1", "::ffff:8.8.8.8", "::7f00:1", "64:ff9b::a00:1", "fe80::1", "fc00::1", "ff02::1", "2002:7f00:1::", "2001:0:1::", "2001:db8::1"] {
            assert!(!is_public(ip.parse().unwrap()), "{ip}");
        }
        for ip in ["8.8.8.8", "104.18.0.1", "2606:4700::1", "2001:4860:4860::8888", "64:ff9b::808:808"] {
            assert!(is_public(ip.parse().unwrap()), "{ip}");
        }
    }

    #[test]
    fn accepts_only_plain_https_addresses_as_ids() {
        assert!(check_id(ID).is_ok() && check_id("https://app.example.com:8443/a/b?c=1").is_ok());
        for id in ["http://app.example.com/c", "https://app.example.com/", "https://app.example.com", "https://a.example/x/../c", "https://a.example/%2e%2e/c", "https://a.example/c#f", "https://u:p@a.example/c",
            "https://127.0.0.1/c", "https://2130706433/c", "https://[::1]/c", "HTTPS://a.example/c", "https://a.example:443/c"] {
            assert!(check_id(id).is_err(), "{id}");
        }
    }

    #[test]
    fn reads_only_documents_that_describe_their_own_address() {
        let document = json!({ "client_id": ID, "client_name": "App", "redirect_uris": ["http://localhost/cb", "app://cb"], "token_endpoint_auth_method": "none" });
        let read_with = |key: &str, value: Value| {
            let mut changed = document.clone();
            changed[key] = value;
            read(ID, changed.to_string().as_bytes(), 0)
        };
        let client = read_with("extra", json!(1)).unwrap();
        assert_eq!((client.id.as_str(), client.name.as_str(), client.redirects), (ID, "App", vec!["http://localhost/cb".to_string()]));
        assert!(read(ID, b"<html>", 0).is_err());
        for (key, value) in [("client_id", json!("https://app.example.com/other")), ("client_name", json!(" ")), ("redirect_uris", json!([])), ("token_endpoint_auth_method", json!("private_key_jwt")), ("client_secret", json!("x"))] {
            assert!(read_with(key, value).is_err(), "{key}");
        }
    }

    #[test]
    fn respects_cache_headers() {
        assert_eq!([max_age("public, max-age=60"), max_age("max-age=60, no-store"), max_age("max-age=99999999"), max_age("public")], [60, 0, MAX_AGE, 0]);
    }

    /// The names resolve to this computer, so the request has to stop before connecting.
    #[tokio::test]
    async fn refuses_names_that_point_to_this_computer() {
        assert!(Documents::new().get("https://localhost/client.json", 0).await.unwrap_err().contains("not on the public internet"));
    }
}
