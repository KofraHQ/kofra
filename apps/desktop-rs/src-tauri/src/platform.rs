//! Which system this is, in the store's words, and which file suits it. Mirrors
//! `apps/api/src/detect.ts` so the sample catalogue picks files the way a real store does.

use crate::model::FileRef;
use std::cmp::Ordering;

/// This computer's operating system as the store names it.
pub fn current_os() -> &'static str {
    match std::env::consts::OS {
        "windows" => "windows",
        "macos" => "macos",
        "linux" => "linux",
        _ => "any",
    }
}

/// This computer's CPU as the store names it.
pub fn current_arch() -> &'static str {
    match std::env::consts::ARCH {
        "x86_64" => "x64",
        "aarch64" => "arm64",
        "x86" => "x86",
        "arm" => "armv7",
        _ => "any",
    }
}

pub fn detect_os(file_name: &str) -> &'static str {
    let n = file_name.to_ascii_lowercase();
    let ext = |list: &[&str]| list.iter().any(|e| n.ends_with(e));
    if ext(&[".msi", ".msix", ".msixbundle", ".appx", ".exe"]) {
        "windows"
    } else if ext(&[".deb", ".rpm", ".appimage", ".snap", ".flatpak"]) {
        "linux"
    } else if ext(&[".dmg", ".pkg"]) {
        "macos"
    } else if ext(&[".apk", ".aab"]) {
        "android"
    } else if ext(&[".ipa"]) {
        "ios"
    } else if ext(&[".bin", ".hex", ".img", ".elf", ".uf2", ".fw", ".dfu"]) {
        "firmware"
    } else {
        "any"
    }
}

pub fn detect_arch(file_name: &str) -> &'static str {
    let n = file_name.to_ascii_lowercase();
    let has = |list: &[&str]| list.iter().any(|e| n.contains(e));
    if has(&["arm64", "aarch64"]) {
        "arm64"
    } else if has(&["armv7", "armhf", "arm32"]) {
        "armv7"
    } else if has(&["x86_64", "amd64", "x64", "win64"]) {
        "x64"
    } else if has(&["universal", "fat"]) {
        "universal"
    } else if has(&["i386", "i486", "i586", "i686", "x86", "win32"]) {
        "x86"
    } else {
        "any"
    }
}

/// The file to offer this computer: same system and CPU first, then the same system with any CPU,
/// then a file for any system. `None` when nothing fits.
pub fn pick<'a>(files: &'a [FileRef], os: &str, arch: &str) -> Option<&'a FileRef> {
    let score = |f: &FileRef| {
        if f.os == os && f.arch == arch {
            4
        } else if f.os == os && (f.arch == "any" || f.arch == "universal") {
            3
        } else if f.os == os && arch == "any" {
            2
        } else if f.os == "any" {
            1
        } else {
            0
        }
    };
    let mut best: Option<(&FileRef, i32)> = None;
    for f in files {
        let s = score(f);
        if s > 0 && best.is_none_or(|(_, b)| s > b) {
            best = Some((f, s));
        }
    }
    best.map(|(f, _)| f)
}

/// Compares dotted versions numerically (1.10.0 > 1.9.3); other parts compare as text.
pub fn compare_versions(a: &str, b: &str) -> Ordering {
    let split = |s: &str| {
        s.split(['.', '+', '-'])
            .map(str::to_owned)
            .collect::<Vec<_>>()
    };
    let (pa, pb) = (split(a), split(b));
    for i in 0..pa.len().max(pb.len()) {
        let x = pa.get(i).map(String::as_str).unwrap_or("0");
        let y = pb.get(i).map(String::as_str).unwrap_or("0");
        let c = match (x.parse::<u64>(), y.parse::<u64>()) {
            (Ok(nx), Ok(ny)) => nx.cmp(&ny),
            _ => x.cmp(y),
        };
        if c != Ordering::Equal {
            return c;
        }
    }
    Ordering::Equal
}

#[cfg(test)]
mod tests {
    use super::*;

    fn f(name: &str) -> FileRef {
        FileRef {
            file_name: name.into(),
            os: detect_os(name).into(),
            arch: detect_arch(name).into(),
            ..Default::default()
        }
    }

    #[test]
    fn versions_compare_numerically() {
        assert_eq!(compare_versions("1.10.0", "1.9.3"), Ordering::Greater);
        assert_eq!(compare_versions("2.0", "2.0.0"), Ordering::Equal);
        assert_eq!(compare_versions("3.1.6", "3.1.7"), Ordering::Less);
        assert_eq!(
            compare_versions("1.0.0-beta", "1.0.0-alpha"),
            Ordering::Greater
        );
    }

    #[test]
    fn detects_files() {
        assert_eq!(detect_os("fleet-flasher-4.2.0-arm64.msi"), "windows");
        assert_eq!(detect_arch("fleet-flasher-4.2.0-arm64.msi"), "arm64");
        assert_eq!(detect_os("rack-log-viewer-1.8.2-x86_64.AppImage"), "linux");
        assert_eq!(detect_arch("rack-log-viewer_1.8.2_amd64.deb"), "x64");
        assert_eq!(detect_os("modbus-lens-0.9.4.vsix"), "any");
    }

    #[test]
    fn picks_the_best_file() {
        let files = vec![
            f("a-x64.msi"),
            f("a-arm64.msi"),
            f("a_amd64.deb"),
            f("a.vsix"),
        ];
        assert_eq!(
            pick(&files, "windows", "arm64").unwrap().file_name,
            "a-arm64.msi"
        );
        assert_eq!(
            pick(&files, "linux", "x64").unwrap().file_name,
            "a_amd64.deb"
        );
        assert_eq!(pick(&files, "macos", "arm64").unwrap().file_name, "a.vsix");
        assert!(pick(&files[..2], "macos", "arm64").is_none());
    }
}
