//! Downloads, verifies and installs apps, and keeps installed.json. The same behaviour as the
//! Electron version's core.cjs (see docs/use/desktop.md), so both read the same files.

use crate::model::{Installed, Update};
use crate::platform::compare_versions;
use futures_util::StreamExt;
use sha2::{Digest, Sha256};
use std::cmp::Ordering;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use tokio::io::AsyncWriteExt;

pub type Registry = BTreeMap<String, Installed>;

/// What to install: one file of one release.
#[derive(Debug, Clone)]
pub struct Job {
    pub slug: String,
    pub name: String,
    pub version: String,
    pub file_name: String,
    pub size: u64,
    pub sha256: Option<String>,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct Progress {
    pub stage: &'static str,
    pub progress: f64,
}

pub struct Installer {
    pub data_dir: PathBuf,
}

impl Installer {
    pub fn new(data_dir: &Path) -> Self {
        Installer {
            data_dir: data_dir.to_path_buf(),
        }
    }

    fn registry_file(&self) -> PathBuf {
        self.data_dir.join("installed.json")
    }

    pub fn downloads_dir(&self) -> PathBuf {
        self.data_dir.join("downloads")
    }

    pub fn installed(&self) -> Registry {
        std::fs::read_to_string(self.registry_file())
            .ok()
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default()
    }

    pub fn save(&self, registry: &Registry) -> Result<(), String> {
        std::fs::create_dir_all(&self.data_dir).map_err(|e| e.to_string())?;
        let tmp = self.registry_file().with_extension("json.tmp");
        std::fs::write(
            &tmp,
            serde_json::to_vec_pretty(registry).unwrap_or_default(),
        )
        .map_err(|e| e.to_string())?;
        std::fs::rename(tmp, self.registry_file()).map_err(|e| e.to_string())
    }

    pub fn record(
        &self,
        job: &Job,
        method: &str,
        place: Option<crate::places::Place>,
    ) -> Result<Installed, String> {
        let mut reg = self.installed();
        let item = Installed {
            slug: job.slug.clone(),
            name: job.name.clone(),
            version: job.version.clone(),
            file_name: job.file_name.clone(),
            method: method.to_string(),
            installed_at: now_iso(),
            place,
        };
        reg.insert(job.slug.clone(), item.clone());
        self.save(&reg)?;
        Ok(item)
    }

    pub fn forget(&self, slug: &str) -> Result<(), String> {
        let mut reg = self.installed();
        reg.remove(slug);
        self.save(&reg)
    }

    /// Streams the download to `<file>.part`, hashing as it goes; renames it only when the SHA-256
    /// matches the store's. A file that doesn't match is deleted and never opened.
    pub async fn download(
        &self,
        res: reqwest::Response,
        job: &Job,
        on_progress: &(dyn Fn(Progress) + Send + Sync),
    ) -> Result<PathBuf, String> {
        if !res.status().is_success() {
            return Err(format!("Download failed (HTTP {})", res.status().as_u16()));
        }
        let dir = self.downloads_dir();
        tokio::fs::create_dir_all(&dir)
            .await
            .map_err(|e| e.to_string())?;
        let target = dir.join(safe_name(&job.file_name));
        let part = target.with_file_name(format!("{}.part", safe_name(&job.file_name)));
        let total = res.content_length().filter(|n| *n > 0).unwrap_or(job.size);
        let mut out = tokio::fs::File::create(&part)
            .await
            .map_err(|e| e.to_string())?;
        let mut hash = Sha256::new();
        let mut received: u64 = 0;
        let mut stream = res.bytes_stream();
        let mut last = 0.0;
        while let Some(chunk) = stream.next().await {
            let chunk = match chunk {
                Ok(c) => c,
                Err(_) => {
                    drop(out);
                    let _ = tokio::fs::remove_file(&part).await;
                    return Err(
                        "The download was interrupted. Check your connection and try again.".into(),
                    );
                }
            };
            received += chunk.len() as u64;
            hash.update(&chunk);
            if let Err(e) = out.write_all(&chunk).await {
                drop(out);
                let _ = tokio::fs::remove_file(&part).await;
                return Err(format!("Couldn't save the download: {e}"));
            }
            if total > 0 {
                let p = (received as f64 / total as f64).min(1.0);
                if p - last >= 0.01 || p >= 1.0 {
                    last = p;
                    on_progress(Progress {
                        stage: "download",
                        progress: p,
                    });
                }
            }
        }
        out.flush().await.map_err(|e| e.to_string())?;
        drop(out);
        let digest = hex::encode(hash.finalize());
        if let Some(expected) = &job.sha256 {
            if !expected.eq_ignore_ascii_case(&digest) {
                let _ = tokio::fs::remove_file(&part).await;
                return Err("The downloaded file doesn't match the store's checksum. It was deleted and not opened.".into());
            }
        }
        tokio::fs::rename(&part, &target)
            .await
            .map_err(|e| e.to_string())?;
        Ok(target)
    }

    /// Compares what's installed with the latest version each app has in the store.
    pub fn updates(
        registry: &Registry,
        latest: &BTreeMap<String, (String, String, bool)>,
    ) -> Vec<Update> {
        registry
            .values()
            .filter_map(|item| {
                let (name, version, has_build) = latest.get(&item.slug)?;
                (version != &item.version
                    && compare_versions(version, &item.version) == Ordering::Greater)
                    .then(|| Update {
                        slug: item.slug.clone(),
                        name: name.clone(),
                        from: item.version.clone(),
                        to: version.clone(),
                        has_build: *has_build,
                    })
            })
            .collect()
    }
}

/// How an installer was handled: "installed", "installed-restart", "opened" or "saved".
pub async fn run_installer(file: &Path) -> Result<&'static str, String> {
    let name = file
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    let ext = file
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| format!(".{}", e.to_ascii_lowercase()))
        .unwrap_or_default();
    let os = std::env::consts::OS;

    if ext == ".vsix" {
        if let Some(editor) = find_editors().into_iter().next() {
            let code = run(
                &editor.1,
                &["--install-extension", path_str(file)?, "--force"],
            )
            .await?;
            if code != 0 {
                return Err(format!(
                    "{} couldn't install the extension (code {code}). Is it up to date?",
                    editor.0
                ));
            }
            return Ok("installed");
        }
        open_path(file)?;
        return Ok("opened");
    }
    if os == "windows" && ext == ".msi" {
        let code = run(
            "msiexec.exe",
            &["/i", path_str(file)?, "/passive", "/norestart"],
        )
        .await?;
        return match code {
            0 => Ok("installed"),
            3010 => Ok("installed-restart"),
            1602 => Err("The installation was cancelled".into()),
            c => Err(format!("The installer failed (code {c})")),
        };
    }
    if os == "windows" && ext == ".exe" {
        let code = run(path_str(file)?, &[]).await?;
        if code != 0 {
            return Err(format!("The installer exited with code {code}"));
        }
        return Ok("installed");
    }
    if os == "linux" && (ext == ".deb" || ext == ".rpm") {
        let pm: Option<Vec<&str>> = if ext == ".deb" {
            which("apt-get").then(|| vec!["apt-get", "install", "-y"])
        } else if which("dnf") {
            Some(vec!["dnf", "install", "-y"])
        } else if which("zypper") {
            Some(vec!["zypper", "--non-interactive", "install"])
        } else {
            None
        };
        if let (Some(mut pm), true) = (pm, which("pkexec")) {
            pm.push(path_str(file)?);
            let code = run("pkexec", &pm).await?;
            return match code {
                0 => Ok("installed"),
                126 | 127 => Err("The installation was cancelled".into()),
                c => Err(format!("The package manager failed (code {c})")),
            };
        }
        open_path(file)?;
        return Ok("opened");
    }
    if os == "linux" && name.ends_with(".appimage") {
        let home = std::env::var_os("HOME")
            .map(PathBuf::from)
            .ok_or("No home folder")?;
        let dir = home.join("Applications");
        tokio::fs::create_dir_all(&dir)
            .await
            .map_err(|e| e.to_string())?;
        let dest = dir.join(file.file_name().ok_or("Bad file name")?);
        tokio::fs::copy(file, &dest)
            .await
            .map_err(|e| e.to_string())?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            tokio::fs::set_permissions(&dest, std::fs::Permissions::from_mode(0o755))
                .await
                .map_err(|e| e.to_string())?;
        }
        return Ok("installed");
    }
    if [".msix", ".msixbundle", ".appx", ".dmg", ".pkg", ".apk"].contains(&ext.as_str()) {
        open_path(file)?;
        return Ok("opened");
    }
    show_in_folder(file);
    Ok("saved")
}

fn path_str(p: &Path) -> Result<&str, String> {
    p.to_str()
        .ok_or_else(|| "The file's path can't be passed to the installer".into())
}

async fn run(cmd: &str, args: &[&str]) -> Result<i32, String> {
    let status = tokio::process::Command::new(cmd)
        .args(args)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .status()
        .await
        .map_err(|e| format!("Couldn't start {cmd}: {e}"))?;
    Ok(status.code().unwrap_or(1))
}

pub fn which(cmd: &str) -> bool {
    std::env::var_os("PATH")
        .map(|paths| std::env::split_paths(&paths).any(|d| d.join(cmd).is_file()))
        .unwrap_or(false)
}

/// VS Code and its close relatives on this computer, best first: (name, command line tool).
pub fn find_editors() -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = Vec::new();
    let mut add = |name: &str, cmd: String| {
        if !out.iter().any(|(_, c)| c == &cmd) {
            out.push((name.to_string(), cmd));
        }
    };
    let home = std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
        .unwrap_or_default();
    match std::env::consts::OS {
        "macos" => {
            for (name, app, bin) in [
                ("VS Code", "Visual Studio Code.app", "code"),
                (
                    "VS Code Insiders",
                    "Visual Studio Code - Insiders.app",
                    "code",
                ),
                ("VSCodium", "VSCodium.app", "codium"),
                ("Cursor", "Cursor.app", "cursor"),
            ] {
                for dir in [PathBuf::from("/Applications"), home.join("Applications")] {
                    let cmd = dir.join(app).join("Contents/Resources/app/bin").join(bin);
                    if cmd.is_file() {
                        add(name, cmd.to_string_lossy().into());
                    }
                }
            }
        }
        "windows" => {
            let local = std::env::var_os("LOCALAPPDATA")
                .map(PathBuf::from)
                .unwrap_or_else(|| home.join("AppData/Local"));
            let programs = std::env::var_os("ProgramFiles")
                .map(PathBuf::from)
                .unwrap_or_else(|| PathBuf::from("C:\\Program Files"));
            for (name, dir, bin) in [
                ("VS Code", "Microsoft VS Code", "code.cmd"),
                (
                    "VS Code Insiders",
                    "Microsoft VS Code Insiders",
                    "code-insiders.cmd",
                ),
                ("VSCodium", "VSCodium", "codium.cmd"),
            ] {
                for base in [local.join("Programs"), programs.clone()] {
                    let cmd = base.join(dir).join("bin").join(bin);
                    if cmd.is_file() {
                        add(name, cmd.to_string_lossy().into());
                    }
                }
            }
        }
        _ => {}
    }
    if std::env::consts::OS != "windows" {
        for (name, bin) in [
            ("VS Code", "code"),
            ("VS Code Insiders", "code-insiders"),
            ("VSCodium", "codium"),
            ("Cursor", "cursor"),
        ] {
            if which(bin) {
                add(name, bin.to_string());
            }
        }
    }
    out
}

/// Opens a file with the system's default app (the software centre, the disk image mounter…).
pub fn open_path(file: &Path) -> Result<(), String> {
    let (cmd, args): (&str, Vec<&std::ffi::OsStr>) = match std::env::consts::OS {
        "windows" => ("explorer", vec![file.as_os_str()]),
        "macos" => ("open", vec![file.as_os_str()]),
        _ => ("xdg-open", vec![file.as_os_str()]),
    };
    std::process::Command::new(cmd)
        .args(args)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("Couldn't open the file: {e}"))
}

/// Shows a file in the system's file manager, selected where the platform allows.
pub fn show_in_folder(file: &Path) {
    let _ = match std::env::consts::OS {
        "windows" => std::process::Command::new("explorer")
            .arg(format!("/select,{}", file.display()))
            .spawn(),
        "macos" => std::process::Command::new("open")
            .arg("-R")
            .arg(file)
            .spawn(),
        _ => std::process::Command::new("xdg-open")
            .arg(file.parent().unwrap_or(file))
            .spawn(),
    };
}

pub fn safe_name(name: &str) -> String {
    let base = name.rsplit(['/', '\\']).next().unwrap_or(name);
    let cleaned: String = base
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || "._+@ -".contains(c) {
                c
            } else {
                '_'
            }
        })
        .take(200)
        .collect();
    let cleaned = cleaned.trim_start_matches('.').to_string();
    if cleaned.is_empty() {
        "file".into()
    } else {
        cleaned
    }
}

/// The current time as ISO 8601 in UTC, without pulling in a date library.
pub fn now_iso() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    iso_from_unix(secs)
}

pub fn iso_from_unix(secs: i64) -> String {
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    // Civil-from-days (Howard Hinnant's algorithm).
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}.000Z",
        rem / 3600,
        rem % 3600 / 60,
        rem % 60
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dates_are_iso() {
        assert_eq!(iso_from_unix(0), "1970-01-01T00:00:00.000Z");
        assert_eq!(iso_from_unix(1_766_000_000), "2025-12-17T19:33:20.000Z");
    }

    #[test]
    fn file_names_are_made_safe() {
        assert_eq!(safe_name("../../etc/passwd"), "passwd");
        assert_eq!(safe_name("C:\\x\\app 1.0.msi"), "app 1.0.msi");
        assert_eq!(safe_name("a$b.deb"), "a_b.deb");
        assert_eq!(safe_name(".."), "file");
    }

    #[test]
    fn registry_round_trips_in_the_electron_format() {
        let dir = tempfile::tempdir().unwrap();
        let inst = Installer::new(dir.path());
        let job = Job {
            slug: "a".into(),
            name: "A".into(),
            version: "1.0.0".into(),
            file_name: "a.deb".into(),
            size: 1,
            sha256: None,
        };
        inst.record(&job, "installed", None).unwrap();
        let raw = std::fs::read_to_string(dir.path().join("installed.json")).unwrap();
        assert!(raw.contains("\"fileName\": \"a.deb\""));
        assert!(raw.contains("\"installedAt\""));
        assert_eq!(inst.installed()["a"].version, "1.0.0");
        inst.forget("a").unwrap();
        assert!(inst.installed().is_empty());
    }

    #[test]
    fn finds_updates() {
        let mut reg = Registry::new();
        reg.insert(
            "a".into(),
            Installed {
                slug: "a".into(),
                version: "1.9.0".into(),
                ..Default::default()
            },
        );
        reg.insert(
            "b".into(),
            Installed {
                slug: "b".into(),
                version: "2.0.0".into(),
                ..Default::default()
            },
        );
        let mut latest = BTreeMap::new();
        latest.insert(
            "a".to_string(),
            ("A".to_string(), "1.10.0".to_string(), true),
        );
        latest.insert(
            "b".to_string(),
            ("B".to_string(), "2.0.0".to_string(), true),
        );
        let u = Installer::updates(&reg, &latest);
        assert_eq!(u.len(), 1);
        assert_eq!(u[0].to, "1.10.0");
    }
}
