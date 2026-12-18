//! Kofra Desktop updating itself. The app asks the store it is connected to, not GitHub: stores
//! often sit on internal networks where computers can't reach the internet, and the store passes
//! on the signed update files (see apps/api/src/desktop-updates.ts).
//!
//! Every update is signed when it is built, and nothing is installed unless its signature matches
//! the public key compiled into this app and the version it was signed for. Builds made without
//! that key (local and development builds) never update themselves. That check is also why
//! stores on plain http are allowed (tauri.conf.json): the transport isn't what protects the
//! install, and requireSignedVersion stops an older signed release being passed off as new.

use serde::Serialize;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};

/// The update signing public key, set by the release build.
const PUBKEY: Option<&str> = option_env!("KOFRA_UPDATER_PUBKEY");

/// The update found by the last check, and whether it is being installed.
#[derive(Default)]
pub struct Pending {
    update: Mutex<Option<Update>>,
    installing: AtomicBool,
}

/// What the window shows about a new version of Kofra Desktop.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct SelfUpdate {
    pub version: String,
    pub notes: String,
    /// available, downloading, installing or failed
    pub state: &'static str,
    /// 0..1 while downloading, when the size is known.
    pub progress: Option<f64>,
    pub message: Option<String>,
}

pub fn enabled() -> bool {
    PUBKEY.is_some_and(|k| !k.trim().is_empty())
}

/// Where the updater asks: the connected store. The placeholders are filled in by the updater.
pub fn endpoint(store_url: &str) -> Result<url::Url, String> {
    let base = store_url.trim_end_matches('/');
    url::Url::parse(&format!(
        "{base}/api/v1/desktop/update?target={{{{target}}}}&arch={{{{arch}}}}&current={{{{current_version}}}}&bundle={{{{bundle_type}}}}"
    ))
    .map_err(|e| e.to_string())
}

fn first_line(e: &impl ToString) -> String {
    e.to_string().lines().next().unwrap_or_default().to_string()
}

/// Asks the store whether a newer Kofra Desktop is out, and tells the window when there is.
/// Quiet on failure: being offline or on an older store isn't worth a message.
pub async fn check(app: &AppHandle, store_url: Option<String>) -> Option<SelfUpdate> {
    let (Some(key), Some(store)) = (PUBKEY.filter(|_| enabled()), store_url) else {
        return None;
    };
    let pending = app.state::<Pending>();
    // An update that is already being installed stays as it is.
    if pending.installing.load(Ordering::SeqCst) {
        return None;
    }
    let updater = app
        .updater_builder()
        .pubkey(key)
        .endpoints(vec![endpoint(&store).ok()?])
        .ok()?
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .ok()?;
    let update = updater.check().await.ok().flatten()?;
    let info = SelfUpdate {
        version: update.version.clone(),
        notes: update.body.clone().unwrap_or_default(),
        state: "available",
        progress: None,
        message: None,
    };
    *pending.update.lock().unwrap() = Some(update);
    let _ = app.emit("self-update", &info);
    Some(info)
}

/// Downloads the waiting update, checks its signature, installs it and restarts.
pub async fn install(app: AppHandle) -> Result<(), String> {
    let pending = app.state::<Pending>();
    let update = pending
        .update
        .lock()
        .unwrap()
        .clone()
        .ok_or("There is no update waiting. Check for updates again.")?;
    if pending.installing.swap(true, Ordering::SeqCst) {
        return Err("The update is already being installed.".into());
    }
    let info = |state, progress, message: Option<String>| SelfUpdate {
        version: update.version.clone(),
        notes: update.body.clone().unwrap_or_default(),
        state,
        progress,
        message,
    };
    let mut got = 0usize;
    let mut last = -1.0f64;
    let result = update
        .download_and_install(
            |chunk, total| {
                got += chunk;
                let p = total.map(|t| (got as f64 / t.max(1) as f64).min(1.0));
                // A few events per percent are plenty.
                if p.is_none_or(|p| p - last >= 0.01) {
                    last = p.unwrap_or(last);
                    let _ = app.emit("self-update", info("downloading", p, None));
                }
            },
            || {
                let _ = app.emit("self-update", info("installing", Some(1.0), None));
            },
        )
        .await;
    match result {
        Ok(()) => {
            // Windows installers close the app themselves; elsewhere start the new version.
            app.restart();
        }
        Err(e) => {
            pending.installing.store(false, Ordering::SeqCst);
            let detail = first_line(&e);
            let message = if detail.to_lowercase().contains("minisign")
                || detail.to_lowercase().contains("signature")
                || detail.to_lowercase().contains("signed")
            {
                "The update wasn't installed because its signature didn't match. Ask your store's admin to check it.".to_string()
            } else {
                format!("The update couldn't be installed: {detail}")
            };
            let _ = app.emit("self-update", info("failed", None, Some(message.clone())));
            Err(message)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn asks_the_connected_store() {
        let u = endpoint("https://apps.example.com/store/").unwrap();
        assert_eq!(u.path(), "/store/api/v1/desktop/update");
        let q = u.query().unwrap();
        // The updater fills these in; they must survive URL parsing as typed.
        for p in [
            "target={{target}}",
            "arch={{arch}}",
            "current={{current_version}}",
            "bundle={{bundle_type}}",
        ] {
            assert!(q.contains(p), "{q} is missing {p}");
        }
        assert!(endpoint("http://10.0.0.5:8080")
            .unwrap()
            .as_str()
            .starts_with("http://10.0.0.5:8080/api/v1/desktop/update?"));
    }

    #[test]
    fn builds_without_a_key_never_update() {
        if PUBKEY.is_none() {
            assert!(!enabled());
        }
    }
}
