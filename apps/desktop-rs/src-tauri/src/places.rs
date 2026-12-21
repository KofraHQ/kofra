//! Where an installed app lives, so Kofra Desktop can open it, show it and uninstall it.
//!
//! Kofra Desktop works this out when it installs an app, from what the installer left behind:
//! - Windows: the new entry in the system's list of installed programs (the registry's Uninstall keys),
//!   which gives the program, its folder and how to uninstall it (msiexec for MSI packages).
//! - Linux: the package's name for .deb and .rpm files, and its menu entry; an AppImage's own file.
//! - macOS: the app in Applications with the app's name, looked up when it's needed, since disk images
//!   and .pkg installers are finished by the person in Finder or Installer.
//!
//! Nothing here runs anything the person didn't ask for: opening and uninstalling happen only on their click.

use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::process::Command;

/// Where an installed app lives. Every part is optional: what isn't known isn't offered.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Place {
    /// A program, an .app bundle, an AppImage, or `desktop:<id>` for a Linux menu entry.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub open: Option<String>,
    /// What "Show where it's installed" opens.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub folder: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub remove: Option<Remove>,
}

/// How to uninstall an app.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Remove {
    /// An MSI package, by its product code: `msiexec /x {code}`.
    Msi { code: String },
    /// The uninstall command the installer registered with Windows.
    Command { line: String },
    /// A Linux package, removed with the system's package manager.
    Package { manager: String, name: String },
    /// A file Kofra Desktop put there itself, such as an AppImage.
    File { path: String },
    /// A macOS app bundle, moved to the Trash.
    MacApp { path: String },
}

/// What's known before an installer runs, to tell afterwards what it added.
#[derive(Debug, Default, Clone)]
pub struct Before {
    windows_keys: BTreeSet<String>,
}

pub fn before() -> Before {
    Before {
        windows_keys: if std::env::consts::OS == "windows" {
            windows_entries().into_iter().map(|e| e.key).collect()
        } else {
            BTreeSet::new()
        },
    }
}

/// Works out where an app went after its installer finished.
pub fn after(file: &Path, name: &str, method: &str, before: &Before) -> Option<Place> {
    if !matches!(method, "installed" | "installed-restart") {
        return None;
    }
    let file_name = file.file_name()?.to_str()?.to_ascii_lowercase();
    match std::env::consts::OS {
        "windows" => {
            let entries = windows_entries();
            let added: Vec<&WinEntry> = entries
                .iter()
                .filter(|e| !before.windows_keys.contains(&e.key))
                .collect();
            // The entry the installer added; if it added several, the one with the app's name.
            let entry = match added.as_slice() {
                [one] => Some(*one),
                many => many
                    .iter()
                    .copied()
                    .find(|e| same_name(&e.display_name, name))
                    .or_else(|| entries.iter().find(|e| same_name(&e.display_name, name))),
            }?;
            Some(entry.place())
        }
        "linux" if file_name.ends_with(".appimage") => {
            let path = home()?.join("Applications").join(file.file_name()?);
            path.is_file().then(|| Place {
                open: Some(path.to_string_lossy().into()),
                folder: path.parent().map(|p| p.to_string_lossy().into()),
                remove: Some(Remove::File {
                    path: path.to_string_lossy().into(),
                }),
            })
        }
        "linux" if file_name.ends_with(".deb") || file_name.ends_with(".rpm") => {
            let (manager, pkg) = if file_name.ends_with(".deb") {
                (
                    "apt-get",
                    output("dpkg-deb", &["-f", file.to_str()?, "Package"])?,
                )
            } else {
                let m = ["dnf", "zypper"]
                    .into_iter()
                    .find(|m| crate::installer::which(m))?;
                (
                    m,
                    output("rpm", &["-qp", "--qf", "%{NAME}", file.to_str()?])?,
                )
            };
            let pkg = pkg.trim().to_string();
            if !valid_package(&pkg) {
                return None;
            }
            Some(linux_package_place(manager, &pkg))
        }
        _ => None,
    }
}

/// The place of an app installed before Kofra Desktop recorded places, or one the person finished
/// installing themselves (a disk image on macOS), found by its name.
pub fn find(name: &str) -> Option<Place> {
    match std::env::consts::OS {
        "macos" => {
            let mut dirs = vec![PathBuf::from("/Applications")];
            if let Some(h) = home() {
                dirs.push(h.join("Applications"));
            }
            for dir in dirs {
                let Ok(list) = std::fs::read_dir(&dir) else {
                    continue;
                };
                for e in list.flatten() {
                    let n = e.file_name().to_string_lossy().to_string();
                    if let Some(stem) = n.strip_suffix(".app") {
                        if same_name(stem, name) {
                            let path = e.path().to_string_lossy().to_string();
                            return Some(Place {
                                open: Some(path.clone()),
                                folder: Some(path.clone()),
                                remove: Some(Remove::MacApp { path }),
                            });
                        }
                    }
                }
            }
            None
        }
        "windows" => windows_entries()
            .iter()
            .find(|e| same_name(&e.display_name, name))
            .map(|e| e.place()),
        _ => None,
    }
}

/// Opens the app.
pub fn open(place: &Place) -> Result<(), String> {
    let target = place
        .open
        .as_deref()
        .ok_or("Kofra Desktop doesn't know how to open this app. Open it from your apps menu.")?;
    let spawn = |cmd: &str, args: &[&str]| {
        Command::new(cmd)
            .args(args)
            .spawn()
            .map(|_| ())
            .map_err(|e| format!("Couldn't open the app: {e}"))
    };
    if let Some(id) = target.strip_prefix("desktop:") {
        if crate::installer::which("gtk-launch") {
            return spawn("gtk-launch", &[id]);
        }
        let entry = format!("/usr/share/applications/{id}.desktop");
        return spawn("gio", &["launch", &entry]);
    }
    let path = Path::new(target);
    if !path.exists() {
        return Err(
            "The app isn't where it was installed any more. It may have been moved or uninstalled."
                .into(),
        );
    }
    match std::env::consts::OS {
        "macos" => spawn("open", &[target]),
        _ => {
            let mut cmd = Command::new(path);
            if let Some(dir) = path.parent() {
                cmd.current_dir(dir);
            }
            cmd.spawn()
                .map(|_| ())
                .map_err(|e| format!("Couldn't open the app: {e}"))
        }
    }
}

/// Shows where the app is installed in the system's file manager.
pub fn show(place: &Place) -> Result<(), String> {
    let folder = place
        .folder
        .as_deref()
        .ok_or("Kofra Desktop doesn't know where this app was installed")?;
    let path = Path::new(folder);
    if !path.exists() {
        return Err(
            "That folder isn't there any more. The app may have been moved or uninstalled.".into(),
        );
    }
    if std::env::consts::OS == "macos" && folder.ends_with(".app") {
        crate::installer::show_in_folder(path);
        Ok(())
    } else {
        crate::installer::open_path(path)
    }
}

/// Uninstalls the app. Windows and the package manager ask for permission themselves where they need it.
pub async fn uninstall(place: &Place) -> Result<(), String> {
    let remove = place
        .remove
        .as_ref()
        .ok_or("Kofra Desktop doesn't know how to uninstall this app. Uninstall it from your system's settings.")?;
    let code = match remove {
        Remove::Msi { code } => {
            if !valid_product_code(code) {
                return Err(
                    "This app's uninstall entry doesn't look right, so Kofra Desktop won't run it"
                        .into(),
                );
            }
            run("msiexec.exe", &["/x", code, "/passive", "/norestart"]).await?
        }
        Remove::Command { line } => run_windows_command(line).await?,
        Remove::Package { manager, name } => {
            if !valid_package(name) {
                return Err(
                    "This app's package name doesn't look right, so Kofra Desktop won't remove it"
                        .into(),
                );
            }
            let args: Vec<&str> = match manager.as_str() {
                "apt-get" => vec!["apt-get", "remove", "-y", name],
                "dnf" => vec!["dnf", "remove", "-y", name],
                "zypper" => vec!["zypper", "--non-interactive", "remove", name],
                _ => {
                    return Err(
                        "Kofra Desktop can't remove packages with that package manager".into(),
                    )
                }
            };
            if !crate::installer::which("pkexec") {
                return Err(format!(
                    "Remove it in a terminal with: sudo {}",
                    args.join(" ")
                ));
            }
            run("pkexec", &args).await?
        }
        Remove::File { path } => {
            tokio::fs::remove_file(path)
                .await
                .or_else(|e| {
                    if e.kind() == std::io::ErrorKind::NotFound {
                        Ok(())
                    } else {
                        Err(e)
                    }
                })
                .map_err(|e| format!("Couldn't delete the app: {e}"))?;
            0
        }
        Remove::MacApp { path } => {
            if !path.ends_with(".app") {
                return Err("That isn't an app, so Kofra Desktop won't move it".into());
            }
            let script = format!(
                "tell application \"Finder\" to delete POSIX file \"{}\"",
                path.replace('\\', "\\\\").replace('"', "\\\"")
            );
            run("osascript", &["-e", &script]).await?
        }
    };
    match code {
        0 | 3010 => Ok(()),
        1602 | 126 | 127 => Err("The uninstall was cancelled".into()),
        c => Err(format!("The uninstaller stopped with code {c}")),
    }
}

/* ---------------- helpers ---------------- */

/// Runs an uninstall command line as Windows registered it, through cmd.exe, without quoting it again:
/// these lines carry their own quotes, such as `"C:\Program Files\App\uninstall.exe" /S`.
#[cfg(windows)]
async fn run_windows_command(line: &str) -> Result<i32, String> {
    use std::os::windows::process::CommandExt;
    let line = line.to_string();
    tokio::task::spawn_blocking(move || {
        std::process::Command::new("cmd.exe")
            .raw_arg(format!("/C \"{line}\""))
            .stdin(std::process::Stdio::null())
            .status()
            .map(|s| s.code().unwrap_or(1))
            .map_err(|e| format!("Couldn't start the uninstaller: {e}"))
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(not(windows))]
async fn run_windows_command(_line: &str) -> Result<i32, String> {
    Err("This app was installed on Windows".into())
}

fn home() -> Option<PathBuf> {
    std::env::var_os("HOME").map(PathBuf::from)
}

fn output(cmd: &str, args: &[&str]) -> Option<String> {
    let out = Command::new(cmd).args(args).output().ok()?;
    out.status
        .success()
        .then(|| String::from_utf8_lossy(&out.stdout).to_string())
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

/// "Fleet Flasher", "fleet-flasher" and "FleetFlasher" are the same name.
pub fn same_name(a: &str, b: &str) -> bool {
    let norm = |s: &str| {
        s.chars()
            .filter(|c| c.is_alphanumeric())
            .flat_map(char::to_lowercase)
            .collect::<String>()
    };
    let (a, b) = (norm(a), norm(b));
    !a.is_empty() && a == b
}

/// A Debian or RPM package name: never something that reads as an option.
pub fn valid_package(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 128
        && name
            .chars()
            .next()
            .is_some_and(|c| c.is_ascii_alphanumeric())
        && name
            .chars()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || "+-._".contains(c))
}

/// An MSI product code: {XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX}.
pub fn valid_product_code(code: &str) -> bool {
    let b = code.as_bytes();
    b.len() == 38
        && b[0] == b'{'
        && b[37] == b'}'
        && code[1..37].char_indices().all(|(i, c)| {
            if [8, 13, 18, 23].contains(&i) {
                c == '-'
            } else {
                c.is_ascii_hexdigit()
            }
        })
}

fn linux_package_place(manager: &str, pkg: &str) -> Place {
    let files = if manager == "apt-get" {
        output("dpkg", &["-L", pkg])
    } else {
        output("rpm", &["-ql", pkg])
    }
    .unwrap_or_default();
    let desktop = files
        .lines()
        .find(|l| l.starts_with("/usr/share/applications/") && l.ends_with(".desktop"));
    let open = desktop.and_then(|d| {
        Path::new(d)
            .file_stem()
            .map(|s| format!("desktop:{}", s.to_string_lossy()))
    });
    // The folder: where the program in the menu entry lives, else the package's first folder under /opt.
    let program = desktop
        .and_then(|d| std::fs::read_to_string(d).ok())
        .and_then(|text| {
            text.lines()
                .find_map(|l| l.strip_prefix("Exec="))
                .and_then(|e| {
                    e.split_whitespace()
                        .next()
                        .map(|s| s.trim_matches('"').to_string())
                })
        })
        .map(|p| {
            if p.starts_with('/') {
                PathBuf::from(p)
            } else {
                std::env::var_os("PATH")
                    .and_then(|paths| {
                        std::env::split_paths(&paths)
                            .map(|d| d.join(&p))
                            .find(|f| f.is_file())
                    })
                    .unwrap_or_default()
            }
        })
        .and_then(|p| std::fs::canonicalize(&p).ok());
    let folder = program
        .as_deref()
        .and_then(Path::parent)
        .map(|p| p.to_string_lossy().to_string())
        .or_else(|| {
            files
                .lines()
                .find(|l| l.starts_with("/opt/") && l.matches('/').count() == 2)
                .map(String::from)
        });
    Place {
        open,
        folder,
        remove: Some(Remove::Package {
            manager: manager.into(),
            name: pkg.into(),
        }),
    }
}

/* ---------------- Windows: the list of installed programs ---------------- */

#[derive(Debug, Default, Clone)]
struct WinEntry {
    key: String,
    display_name: String,
    display_icon: String,
    install_location: String,
    uninstall: String,
    quiet_uninstall: String,
    msi: bool,
}

impl WinEntry {
    fn place(&self) -> Place {
        let code = self.key.rsplit('\\').next().unwrap_or_default().to_string();
        let icon = self
            .display_icon
            .trim()
            .trim_matches('"')
            .split(',')
            .next()
            .unwrap_or_default()
            .trim()
            .to_string();
        let open = icon
            .to_ascii_lowercase()
            .ends_with(".exe")
            .then_some(icon.clone());
        let folder = Some(self.install_location.trim().trim_matches('"').to_string())
            .filter(|f| !f.is_empty())
            .or_else(|| {
                // Split by hand, so a Windows path reads the same in tests on other systems.
                open.as_deref()
                    .and_then(|o| o.rfind(['\\', '/']).map(|i| o[..i].to_string()))
            });
        let remove = if self.msi && valid_product_code(&code) {
            Some(Remove::Msi { code })
        } else {
            Some(if self.quiet_uninstall.is_empty() {
                &self.uninstall
            } else {
                &self.quiet_uninstall
            })
            .filter(|l| !l.is_empty())
            .map(|l| Remove::Command { line: l.clone() })
        };
        Place {
            open,
            folder,
            remove,
        }
    }
}

const UNINSTALL_KEYS: [&str; 3] = [
    r"HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall",
    r"HKLM\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall",
    r"HKCU\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall",
];

fn windows_entries() -> Vec<WinEntry> {
    let mut all = Vec::new();
    for root in UNINSTALL_KEYS {
        if let Some(text) = output("reg.exe", &["query", root, "/s"]) {
            all.extend(parse_reg(&text));
        }
    }
    all
}

/// Reads the output of `reg query <key> /s`: a key's path on its own line, then its values, indented.
fn parse_reg(text: &str) -> Vec<WinEntry> {
    let mut out: Vec<WinEntry> = Vec::new();
    for line in text.lines() {
        if line.starts_with("HKEY_") {
            out.push(WinEntry {
                key: line.trim().to_string(),
                ..Default::default()
            });
            continue;
        }
        let Some(e) = out.last_mut() else { continue };
        let t = line.trim_start();
        let mut parts = t.splitn(3, "    ");
        let (Some(name), Some(_kind), Some(value)) = (parts.next(), parts.next(), parts.next())
        else {
            continue;
        };
        let value = value.trim().to_string();
        match name {
            "DisplayName" => e.display_name = value,
            "DisplayIcon" => e.display_icon = value,
            "InstallLocation" => e.install_location = value,
            "UninstallString" => e.uninstall = value,
            "QuietUninstallString" => e.quiet_uninstall = value,
            "WindowsInstaller" => e.msi = value == "0x1",
            _ => {}
        }
    }
    // Only a program's own entry: one with a name and a way to uninstall it, not its subkeys.
    out.retain(|e| !e.display_name.is_empty() && (!e.uninstall.is_empty() || e.msi));
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const REG: &str = r#"
HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\{0A1B2C3D-1111-2222-3333-444455556666}
    DisplayName    REG_SZ    Fleet Flasher
    DisplayIcon    REG_SZ    C:\Program Files\Fleet Flasher\fleet-flasher.exe,0
    InstallLocation    REG_SZ    C:\Program Files\Fleet Flasher\
    UninstallString    REG_EXPAND_SZ    MsiExec.exe /X{0A1B2C3D-1111-2222-3333-444455556666}
    WindowsInstaller    REG_DWORD    0x1

HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\LabelStudio
    DisplayName    REG_SZ    Label Studio
    DisplayIcon    REG_SZ    "C:\Users\a\AppData\Local\Label Studio\label.exe"
    UninstallString    REG_SZ    "C:\Users\a\AppData\Local\Label Studio\uninstall.exe"
    QuietUninstallString    REG_SZ    "C:\Users\a\AppData\Local\Label Studio\uninstall.exe" /S

HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\NoName
    SystemComponent    REG_DWORD    0x1
"#;

    #[test]
    fn reads_the_windows_list_of_installed_programs() {
        let e = parse_reg(REG);
        assert_eq!(e.len(), 2);
        let ff = e[0].place();
        assert_eq!(
            ff.open.as_deref(),
            Some(r"C:\Program Files\Fleet Flasher\fleet-flasher.exe")
        );
        assert_eq!(
            ff.folder.as_deref(),
            Some(r"C:\Program Files\Fleet Flasher\")
        );
        assert_eq!(
            ff.remove,
            Some(Remove::Msi {
                code: "{0A1B2C3D-1111-2222-3333-444455556666}".into()
            })
        );
        let ls = e[1].place();
        assert_eq!(
            ls.open.as_deref(),
            Some(r"C:\Users\a\AppData\Local\Label Studio\label.exe")
        );
        assert_eq!(
            ls.folder.as_deref(),
            Some(r"C:\Users\a\AppData\Local\Label Studio")
        );
        assert_eq!(
            ls.remove,
            Some(Remove::Command {
                line: r#""C:\Users\a\AppData\Local\Label Studio\uninstall.exe" /S"#.into()
            })
        );
    }

    #[test]
    fn checks_names_and_codes_before_running_anything() {
        assert!(same_name("Fleet Flasher", "fleet-flasher"));
        assert!(!same_name("Fleet", "Fleet Flasher"));
        assert!(valid_package("fleet-flasher"));
        assert!(valid_package("libfoo2.0+dfsg"));
        assert!(!valid_package("-y"));
        assert!(!valid_package("foo bar"));
        assert!(!valid_package("Foo"));
        assert!(valid_product_code("{0A1B2C3D-1111-2222-3333-444455556666}"));
        assert!(!valid_product_code("{0A1B2C3D-1111-2222-3333-44445555666}"));
        assert!(!valid_product_code("0A1B2C3D-1111-2222-3333-444455556666"));
    }

    #[test]
    fn keeps_a_place_in_installed_json() {
        let p = Place {
            open: Some("/home/a/Applications/rack.AppImage".into()),
            folder: Some("/home/a/Applications".into()),
            remove: Some(Remove::File {
                path: "/home/a/Applications/rack.AppImage".into(),
            }),
        };
        let json = serde_json::to_string(&p).unwrap();
        assert!(json.contains(r#""kind":"file""#));
        assert_eq!(serde_json::from_str::<Place>(&json).unwrap(), p);
        assert_eq!(serde_json::to_string(&Place::default()).unwrap(), "{}");
    }

    #[tokio::test]
    async fn uninstalls_an_appimage_by_deleting_its_file() {
        let dir = std::env::temp_dir().join(format!("kofra-place-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("rack.AppImage");
        std::fs::write(&f, b"x").unwrap();
        let p = Place {
            remove: Some(Remove::File {
                path: f.to_string_lossy().into(),
            }),
            ..Default::default()
        };
        uninstall(&p).await.unwrap();
        assert!(!f.exists());
        // Already gone counts as uninstalled.
        uninstall(&p).await.unwrap();
        let bad = Place {
            remove: Some(Remove::Package {
                manager: "apt-get".into(),
                name: "-y".into(),
            }),
            ..Default::default()
        };
        assert!(uninstall(&bad).await.is_err());
        std::fs::remove_dir_all(&dir).ok();
    }
}
