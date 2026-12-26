//! What survives a restart, kept in a file in the app data folder that only this user can read.

use super::oauth::{Client, Grant};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

const FILE: &str = "mcp.json";
/// Below the ranges systems hand out for outgoing connections, so it is rarely taken.
pub const DEFAULT_PORT: u16 = 23847;

/// Tokens appear here only as hashes.
#[derive(Serialize, Deserialize, Clone)]
#[serde(default)]
pub struct Config {
    pub enabled: bool,
    pub port: u16,
    pub clients: Vec<Client>,
    pub grants: Vec<Grant>,
}

impl Default for Config {
    fn default() -> Config {
        Config { enabled: false, port: DEFAULT_PORT, clients: vec![], grants: vec![] }
    }
}

impl Config {
    pub fn load(dir: &Path) -> Config {
        fs::read(dir.join(FILE)).ok().and_then(|json| serde_json::from_slice(&json).ok()).unwrap_or_default()
    }

    pub fn save(&self, dir: &Path) -> Result<(), String> {
        let json = serde_json::to_vec_pretty(self).map_err(|e| e.to_string())?;
        crate::files::write_private(&dir.join(FILE), &json).map_err(|e| format!("Could not save the MCP settings: {e}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn remembers_the_choice_and_survives_a_damaged_file() {
        let dir = tempfile::tempdir().unwrap();
        assert!(!Config::load(dir.path()).enabled, "off until the user turns it on");
        Config { enabled: true, port: 4000, ..Config::default() }.save(dir.path()).unwrap();
        let again = Config::load(dir.path());
        assert!(again.enabled && again.port == 4000);
        fs::write(dir.path().join(FILE), "{").unwrap();
        assert!(!Config::load(dir.path()).enabled);
    }

    #[cfg(unix)]
    #[test]
    fn only_the_owner_can_read_the_file() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        // A file someone loosened is tightened again by the next save.
        fs::write(dir.path().join(FILE), "{}").unwrap();
        fs::set_permissions(dir.path().join(FILE), fs::Permissions::from_mode(0o644)).unwrap();
        Config::default().save(dir.path()).unwrap();
        assert_eq!(fs::metadata(dir.path().join(FILE)).unwrap().permissions().mode() & 0o777, 0o600);
    }
}
