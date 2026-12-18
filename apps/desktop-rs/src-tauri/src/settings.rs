//! settings.json: which store this app is connected to, the read-only sign-in token, recent
//! stores and the colour scheme. Written atomically; readable only by this user on Unix.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Recent {
    pub url: String,
    pub name: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Settings {
    /// The store's address, such as `https://apps.example.com` or `https://host/store`.
    pub store_url: Option<String>,
    /// Browse the built-in sample catalogue instead of a store.
    pub demo: bool,
    /// A read-only API token from the store's app sign-in (`/api/v1/auth/token` or the device flow).
    pub token: Option<String>,
    pub user: Option<crate::model::User>,
    pub recent: Vec<Recent>,
    /// "system", "light" or "dark".
    pub appearance: Option<String>,
}

impl Settings {
    pub fn file(dir: &Path) -> PathBuf {
        dir.join("settings.json")
    }

    pub fn load(dir: &Path) -> Settings {
        std::fs::read_to_string(Self::file(dir))
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    }

    pub fn save(&self, dir: &Path) -> std::io::Result<()> {
        std::fs::create_dir_all(dir)?;
        let file = Self::file(dir);
        let tmp = file.with_extension("json.tmp");
        std::fs::write(&tmp, serde_json::to_vec_pretty(self).unwrap_or_default())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std::fs::set_permissions(&tmp, std::fs::Permissions::from_mode(0o600));
        }
        std::fs::rename(tmp, file)
    }

    /// Remembers a store at the top of the recent list (five at most).
    pub fn remember(&mut self, url: &str, name: &str) {
        self.recent.retain(|r| r.url != url);
        self.recent.insert(
            0,
            Recent {
                url: url.into(),
                name: name.into(),
            },
        );
        self.recent.truncate(5);
    }
}

/// Normalises what someone typed into a store address: adds https:// when there's no scheme,
/// keeps a path (stores can live under `/store`) and drops trailing slashes.
pub fn normalise_store_url(input: &str) -> Result<String, String> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Err("Type your store's address, for example https://apps.example.com".into());
    }
    let with_scheme = if trimmed.contains("://") {
        trimmed.to_string()
    } else {
        format!("https://{trimmed}")
    };
    let u = url::Url::parse(&with_scheme).map_err(|_| {
        "That doesn't look like a web address. Try https://apps.example.com".to_string()
    })?;
    if u.scheme() != "http" && u.scheme() != "https" {
        return Err("Use an http:// or https:// address".into());
    }
    let host = u.host_str().ok_or("That address has no host name")?;
    let port = u.port().map(|p| format!(":{p}")).unwrap_or_default();
    let path = u.path().trim_end_matches('/');
    Ok(format!("{}://{}{}{}", u.scheme(), host, port, path))
}

/// The Electron version of Kofra Desktop kept its settings and installed list in a "Kofra" folder in
/// the user's config directory. On first start, carry the store address and installed apps over.
pub fn import_legacy(legacy_dir: &Path, data_dir: &Path) {
    if Settings::file(data_dir).exists() || !legacy_dir.is_dir() {
        return;
    }
    #[derive(Deserialize, Default)]
    #[serde(rename_all = "camelCase", default)]
    struct Old {
        store_url: Option<String>,
        recent: Vec<Recent>,
    }
    let old: Old = std::fs::read_to_string(legacy_dir.join("settings.json"))
        .ok()
        .and_then(|s| serde_json::from_str(&s).ok())
        .unwrap_or_default();
    if old.store_url.is_none() {
        return;
    }
    let s = Settings {
        store_url: old.store_url,
        recent: old.recent,
        ..Default::default()
    };
    let _ = s.save(data_dir);
    let installed = legacy_dir.join("installed.json");
    if installed.exists() {
        let _ = std::fs::copy(installed, data_dir.join("installed.json"));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn normalises_addresses() {
        assert_eq!(
            normalise_store_url("apps.example.com/").unwrap(),
            "https://apps.example.com"
        );
        assert_eq!(
            normalise_store_url("http://10.0.0.5:8080/store/").unwrap(),
            "http://10.0.0.5:8080/store"
        );
        assert!(normalise_store_url("ftp://x").is_err());
        assert!(normalise_store_url("  ").is_err());
    }

    #[test]
    fn remembers_five_recent_stores() {
        let mut s = Settings::default();
        for i in 0..7 {
            s.remember(&format!("https://s{i}"), "S");
        }
        s.remember("https://s3", "Three");
        assert_eq!(s.recent.len(), 5);
        assert_eq!(s.recent[0].name, "Three");
    }

    #[test]
    fn imports_the_electron_settings_once() {
        let legacy = tempfile::tempdir().unwrap();
        let data = tempfile::tempdir().unwrap();
        std::fs::write(legacy.path().join("settings.json"), r#"{"storeUrl":"https://apps.example.com","recent":[{"url":"https://apps.example.com","name":"Apps"}]}"#).unwrap();
        std::fs::write(legacy.path().join("installed.json"), "{}").unwrap();
        import_legacy(legacy.path(), data.path());
        let s = Settings::load(data.path());
        assert_eq!(s.store_url.as_deref(), Some("https://apps.example.com"));
        assert!(data.path().join("installed.json").exists());
    }
}
