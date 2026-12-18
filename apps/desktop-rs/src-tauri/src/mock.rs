//! A sample catalogue, so the app can be explored before it's connected to a store (and so the
//! interface can be developed and tested without a server). It follows the store's own demo data
//! (apps/api/src/demo.ts). Icons and screenshots are drawn here as SVG in each app's colours.

use crate::model::*;
use crate::platform::{current_arch, current_os, detect_arch, detect_os, pick};

/// The eight colour pairs the store uses for app icons and banners (apps/web/public/ui.js).
pub const TONES: [(&str, &str); 8] = [
    ("#F59E0B", "#EA580C"),
    ("#8B5CF6", "#6366F1"),
    ("#0EA5E9", "#2563EB"),
    ("#10B981", "#0D9488"),
    ("#F43F5E", "#DB2777"),
    ("#64748B", "#1E293B"),
    ("#84CC16", "#16A34A"),
    ("#D946EF", "#9333EA"),
];

struct Sample {
    slug: &'static str,
    name: &'static str,
    kind: &'static str,
    category: &'static str,
    publisher: &'static str,
    summary: &'static str,
    description: &'static str,
    version: &'static str,
    previous: Option<&'static str>,
    days_ago: i64,
    notes: &'static str,
    files: &'static [&'static str],
    downloads: u64,
    ratings: [u64; 5], // five stars first
    likes: u64,
    promo: Option<(&'static str, u8)>,
}

const SAMPLES: &[Sample] = &[
    Sample {
        slug: "fleet-flasher", name: "Fleet Flasher", kind: "windows", category: "Production", publisher: "Production Engineering",
        summary: "Flash firmware to many boards over USB at once, with per-port logs.",
        description: "Fleet Flasher programs up to 32 boards in parallel from one PC.\n\nEach USB port gets its own log, progress bar and pass/fail result, and the run report can be exported as CSV for the line supervisor.\n\nSupports STM32 (DFU and SWD via ST-LINK), ESP32 (serial bootloader) and TI C2000 (UART boot).",
        version: "4.2.0", previous: Some("4.1.0"), days_ago: 1, notes: "Per-port logs can be exported as CSV.\nFixed a hang when a hub is unplugged mid-flash.",
        files: &["fleet-flasher-4.2.0-x64.msi", "fleet-flasher-4.2.0-arm64.msi", "fleet-flasher_4.2.0_amd64.deb", "fleet-flasher_4.2.0_arm64.deb", "fleet-flasher-4.2.0-universal.dmg"],
        downloads: 4210, ratings: [64, 18, 5, 1, 1], likes: 212, promo: Some(("Flash 32 boards at once", 2)),
    },
    Sample {
        slug: "modbus-lens", name: "Modbus Lens", kind: "vscode-extension", category: "Developer tools", publisher: "Firmware Tools",
        summary: "Decode Modbus RTU and TCP frames inline while you debug.",
        description: "Highlights Modbus frames in serial and TCP captures, decodes function codes and register maps, and flags CRC errors.\n\nRegister maps are read from a simple YAML file in your workspace.",
        version: "0.9.4", previous: Some("0.9.3"), days_ago: 3, notes: "Register maps can now include scaling and units.",
        files: &["modbus-lens-0.9.4.vsix"], downloads: 2630, ratings: [41, 12, 3, 0, 1], likes: 148, promo: Some(("Read the wire, not the hex", 1)),
    },
    Sample {
        slug: "field-companion", name: "Field Companion", kind: "android", category: "Service", publisher: "Service Apps",
        summary: "Commission drives on site over Bluetooth and upload the report.",
        description: "Guided commissioning for field engineers: connect over Bluetooth, read parameters, run the checklist and upload a signed report.",
        version: "2.3.0", previous: Some("2.2.1"), days_ago: 6, notes: "Offline mode for sites without coverage.",
        files: &["field-companion-2.3.0.apk"], downloads: 2100, ratings: [30, 14, 4, 2, 0], likes: 96, promo: Some(("Commissioning, without the paperwork", 3)),
    },
    Sample {
        slug: "gateway-firmware", name: "Gateway Firmware", kind: "firmware", category: "Firmware", publisher: "IoT Platform",
        summary: "Cellular gateway image with OTA delta packages.",
        description: "Production image for the cellular IoT gateway. Includes the bootloader, application image and an OTA delta from the previous release.",
        version: "3.1.7", previous: Some("3.1.6"), days_ago: 2, notes: "Modem watchdog recovers after network loss within 60 s.",
        files: &["gateway-firmware-3.1.7.bin", "gateway-firmware-3.1.6-to-3.1.7.delta.bin"], downloads: 3800, ratings: [22, 9, 2, 0, 0], likes: 61, promo: None,
    },
    Sample {
        slug: "release-notes-mcp", name: "Release Notes MCP", kind: "mcp-server", category: "AI", publisher: "Developer Experience",
        summary: "Lets AI assistants search release notes and changelogs across products.",
        description: "An MCP server that indexes release notes from this store and your Git repositories, so assistants can answer \"what changed in 4.2?\" with links.",
        version: "0.3.0", previous: None, days_ago: 5, notes: "First beta.",
        files: &["release-notes-mcp-0.3.0-x64.msi", "release-notes-mcp_0.3.0_amd64.deb", "release-notes-mcp-0.3.0-universal.pkg"], downloads: 450, ratings: [9, 4, 1, 0, 0], likes: 37, promo: None,
    },
    Sample {
        slug: "rack-log-viewer", name: "Rack Log Viewer", kind: "linux", category: "Testing", publisher: "Firmware Tools",
        summary: "Tail and filter device logs from the test rack.",
        description: "Connects to every board on the test rack over serial-over-IP and merges their logs into one filterable view.",
        version: "1.8.2", previous: Some("1.8.1"), days_ago: 9, notes: "Regex filters are remembered per rack.",
        files: &["rack-log-viewer_1.8.2_amd64.deb", "rack-log-viewer-1.8.2-x86_64.AppImage"], downloads: 900, ratings: [12, 8, 2, 1, 0], likes: 40, promo: None,
    },
    Sample {
        slug: "label-studio", name: "Label Studio", kind: "windows", category: "Operations", publisher: "Production Engineering",
        summary: "Print asset and serial labels from the stores desk.",
        description: "Prints serial-number and asset labels on Zebra and Brother printers from a CSV or a barcode scan.",
        version: "1.2.0", previous: None, days_ago: 14, notes: "Brother QL-820NWB support.",
        files: &["label-studio-1.2.0-x64.msi"], downloads: 300, ratings: [5, 3, 1, 0, 0], likes: 12, promo: None,
    },
    Sample {
        slug: "can-scope", name: "CAN Scope", kind: "windows", category: "Testing", publisher: "Firmware Tools",
        summary: "Capture, decode and plot CAN and J1939 traffic in real time.",
        description: "CAN Scope records CAN 2.0 and CAN FD traffic from PEAK, Kvaser and SocketCAN adapters, decodes J1939 and DBC signals, and plots them live.\n\nCaptures can be replayed onto the bus for bench tests.",
        version: "2.0.1", previous: Some("1.9.0"), days_ago: 4, notes: "DBC files with multiplexed signals decode correctly.\nNew dark theme.",
        files: &["can-scope-2.0.1-x64.msi", "can-scope_2.0.1_amd64.deb", "can-scope-2.0.1-universal.dmg"], downloads: 1700, ratings: [28, 10, 2, 1, 0], likes: 88, promo: None,
    },
    Sample {
        slug: "shift-handover", name: "Shift Handover", kind: "android", category: "Operations", publisher: "Service Apps",
        summary: "Hand over open issues between shifts with photos and checklists.",
        description: "Supervisors log open issues, photos and checklist results at the end of a shift; the next shift sees them on arrival and signs them off.",
        version: "1.4.0", previous: Some("1.3.2"), days_ago: 11, notes: "Photos are compressed before upload.",
        files: &["shift-handover-1.4.0.apk"], downloads: 640, ratings: [7, 6, 2, 1, 0], likes: 21, promo: None,
    },
    Sample {
        slug: "kofra-sdk", name: "Kofra SDK for Python", kind: "python", category: "Developer tools", publisher: "Developer Experience",
        summary: "Send usage events and crash reports from Python apps to the store.",
        description: "A small Python package that sends sessions, custom events and crash reports to your Kofra store's Insights.\n\nNo dependencies beyond the standard library.",
        version: "1.1.0", previous: Some("1.0.2"), days_ago: 20, notes: "Batching and retries when the network is down.",
        files: &["kofra_sdk-1.1.0-py3-none-any.whl"], downloads: 520, ratings: [8, 2, 0, 0, 0], likes: 30, promo: None,
    },
    Sample {
        slug: "drive-tuner", name: "Drive Tuner", kind: "windows", category: "Engineering", publisher: "Production Engineering",
        summary: "Read, compare and write drive parameters over Modbus or USB.",
        description: "Connect to a drive, read every parameter group, compare against a saved profile and write only the differences.\n\nProfiles can be shared through the store as plain files.",
        version: "5.0.0", previous: Some("4.8.3"), days_ago: 7, notes: "Profiles can be compared side by side.\nFaster reads over Modbus TCP.",
        files: &["drive-tuner-5.0.0-x64.msi", "drive-tuner-5.0.0-arm64.msi", "drive-tuner_5.0.0_amd64.deb"], downloads: 2900, ratings: [44, 15, 4, 1, 1], likes: 130, promo: None,
    },
    Sample {
        slug: "pinout-atlas", name: "Pinout Atlas", kind: "web", category: "Engineering", publisher: "IoT Platform",
        summary: "Searchable connector pinouts and wiring diagrams for every board.",
        description: "Every connector on every board, searchable by signal name, with wiring diagrams you can print for the bench.",
        version: "2026.12", previous: None, days_ago: 16, notes: "Added the new gateway carrier board.",
        files: &["pinout-atlas-2026.12.zip"], downloads: 1300, ratings: [15, 4, 1, 0, 0], likes: 55, promo: None,
    },
    Sample {
        slug: "serial-bridge", name: "Serial Bridge", kind: "linux", category: "Developer tools", publisher: "Developer Experience",
        summary: "Share a USB serial port over the network, securely.",
        description: "Turns any Linux box next to the bench into a serial server, with TLS and per-user access, so you can debug boards from your desk.",
        version: "0.7.2", previous: Some("0.7.1"), days_ago: 30, notes: "Reconnects when the USB adapter is replugged.",
        files: &["serial-bridge_0.7.2_amd64.deb", "serial-bridge_0.7.2_arm64.deb", "serial-bridge-0.7.2-x64.msi"], downloads: 410, ratings: [6, 3, 1, 0, 0], likes: 18, promo: None,
    },
    Sample {
        slug: "quality-board", name: "Quality Board", kind: "macos", category: "Operations", publisher: "Production Engineering",
        summary: "Live first-pass yield, defects and test results for every line.",
        description: "A wall display for the production floor: first-pass yield, top defects and the latest test results per line, updated every minute.",
        version: "3.3.0", previous: Some("3.2.0"), days_ago: 12, notes: "Full-screen mode remembers the display it was on.",
        files: &["quality-board-3.3.0-universal.dmg", "quality-board-3.3.0-x64.msi"], downloads: 780, ratings: [10, 7, 2, 0, 0], likes: 27, promo: None,
    },
];

const AUTHORS: [&str; 8] = [
    "Asha Rao",
    "Daniel Kim",
    "Meera Iyer",
    "Tom Becker",
    "Lina Haddad",
    "Ravi Menon",
    "Sofia Marin",
    "Ken Ito",
];
const REVIEWS: [(u8, &str); 6] = [
    (
        5,
        "Saves us an hour every production run. Exactly what QA asked for.",
    ),
    (
        4,
        "Works well. Would love keyboard shortcuts for the common actions.",
    ),
    (5, "Finally one place to get the right version."),
    (
        3,
        "Good, but the first run needs admin rights to install the driver.",
    ),
    (
        5,
        "Solid and fast. The latest update fixed the only problem I had.",
    ),
    (
        4,
        "Does what it says. The documentation could use more examples.",
    ),
];

/// Same hash as the web store's toneOf, so an app has the same colours everywhere.
pub fn tone_of(key: &str) -> usize {
    let mut h: u32 = 0;
    for c in key.encode_utf16() {
        h = h.wrapping_mul(31).wrapping_add(c as u32);
    }
    (h % TONES.len() as u32) as usize
}

fn iso_days_ago(days: i64) -> String {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    crate::installer::iso_from_unix(now - days * 86_400 - 3_600 * 5)
}

fn files_of(s: &Sample) -> Vec<FileRef> {
    s.files
        .iter()
        .enumerate()
        .map(|(i, name)| FileRef {
            id: format!("{}-{}", s.slug, i),
            file_name: name.to_string(),
            os: detect_os(name).into(),
            arch: detect_arch(name).into(),
            size: 2_400_000 + (name.len() as u64 * 731_003) % 48_000_000,
            sha256: None,
            signed: s.kind == "windows" || s.kind == "android",
            url: Some(format!("/download/{}-{}", s.slug, i)),
        })
        .collect()
}

fn rating(s: &Sample) -> (f64, u64) {
    let count: u64 = s.ratings.iter().sum();
    let total: u64 = s
        .ratings
        .iter()
        .enumerate()
        .map(|(i, n)| (5 - i as u64) * n)
        .sum();
    (
        if count > 0 {
            total as f64 / count as f64
        } else {
            0.0
        },
        count,
    )
}

fn summary_of(s: &Sample) -> AppSummary {
    let files = files_of(s);
    let mut platforms: Vec<String> = Vec::new();
    for f in &files {
        if !platforms.contains(&f.os) {
            platforms.push(f.os.clone());
        }
    }
    let (avg, count) = rating(s);
    AppSummary {
        slug: s.slug.into(),
        name: s.name.into(),
        app_type: s.kind.into(),
        category: Some(s.category.into()),
        summary: s.summary.into(),
        publisher: Some(s.publisher.into()),
        version: Some(s.version.into()),
        channel: Some(if s.previous.is_none() && s.slug == "release-notes-mcp" {
            "beta".into()
        } else {
            "stable".into()
        }),
        updated_at: Some(iso_days_ago(s.days_ago)),
        first_published_at: Some(iso_days_ago(
            s.days_ago + if s.previous.is_some() { 200 } else { 0 },
        )),
        icon_url: Some(format!("sample:icon/{}", s.slug)),
        platforms,
        matched: pick(&files, current_os(), current_arch()).cloned(),
        downloads: s.downloads,
        downloads_30d: s.downloads / 5,
        rating: avg,
        rating_count: count,
        likes: s.likes,
        promoted_at: s.promo.map(|_| iso_days_ago(s.days_ago)),
        promo_headline: s.promo.map(|(h, _)| h.into()),
        promo_tone: s.promo.map(|(_, t)| t),
        locked: false,
    }
}

pub fn apps(q: Option<&str>, app_type: Option<&str>) -> AppList {
    let q = q.map(|q| q.trim().to_lowercase()).filter(|q| !q.is_empty());
    let mut items: Vec<AppSummary> = SAMPLES
        .iter()
        .filter(|s| app_type.is_none_or(|t| t.is_empty() || s.kind == t))
        .filter(|s| {
            q.as_ref().is_none_or(|q| {
                s.name.to_lowercase().contains(q)
                    || s.summary.to_lowercase().contains(q)
                    || s.publisher.to_lowercase().contains(q)
                    || s.category.to_lowercase().contains(q)
            })
        })
        .map(summary_of)
        .collect();
    // Apps with a build for this computer first, then the most recently updated, as the store does.
    items.sort_by(|a, b| {
        b.matched
            .is_some()
            .cmp(&a.matched.is_some())
            .then(b.updated_at.cmp(&a.updated_at))
    });
    let total = items.len();
    AppList { items, total }
}

pub fn app(slug: &str) -> Result<AppDetail, String> {
    let s = SAMPLES
        .iter()
        .find(|s| s.slug == slug)
        .ok_or("Not found. It may have been removed")?;
    let sum = summary_of(s);
    let files = files_of(s);
    let latest = Release {
        id: format!("{}-latest", s.slug),
        version: s.version.into(),
        channel: sum.channel.clone(),
        state: "published".into(),
        notes: Some(s.notes.into()),
        published_at: sum.updated_at.clone(),
        files: files.clone(),
    };
    let mut releases = vec![latest.clone()];
    if let Some(prev) = s.previous {
        releases.push(Release {
            id: format!("{}-previous", s.slug),
            version: prev.into(),
            channel: Some("stable".into()),
            state: "published".into(),
            notes: Some("Bug fixes and performance improvements.".into()),
            published_at: Some(iso_days_ago(s.days_ago + 34)),
            files: files
                .iter()
                .map(|f| FileRef {
                    id: format!("{}-old", f.id),
                    file_name: f.file_name.replace(s.version, prev),
                    url: f.url.as_ref().map(|u| format!("{u}-old")),
                    ..f.clone()
                })
                .collect(),
        });
    }
    let (average, count) = rating(s);
    let daily = (0..30)
        .map(|i| DailyCount {
            day: format!("d{i}"),
            n: (s.downloads / 150)
                + ((i as u64 * 7 + s.slug.len() as u64) % 9) * (s.downloads / 1500 + 1),
        })
        .collect();
    Ok(AppDetail {
        slug: s.slug.into(),
        name: s.name.into(),
        app_type: s.kind.into(),
        category: Some(s.category.into()),
        homepage: None,
        summary: s.summary.into(),
        description: s.description.into(),
        publisher: Some(s.publisher.into()),
        icon_url: sum.icon_url.clone(),
        screenshots: (1..=3)
            .map(|i| Screenshot {
                id: format!("{}-{}", s.slug, i),
                caption: None,
                url: format!("sample:shot/{}/{}", s.slug, i),
            })
            .collect(),
        matched: sum.matched.clone(),
        latest: Some(latest),
        releases,
        rating: RatingInfo {
            average,
            count,
            histogram: s
                .ratings
                .iter()
                .enumerate()
                .map(|(i, n)| HistogramBar {
                    star: 5 - i as u8,
                    count: *n,
                })
                .collect(),
        },
        downloads: DownloadInfo {
            total: s.downloads,
            last30_days: s.downloads / 5,
            daily,
        },
        likes: LikeInfo {
            count: s.likes,
            liked_by_me: false,
        },
        my_review: None,
        locked: false,
    })
}

pub fn reviews(slug: &str) -> ReviewPage {
    let i = SAMPLES.iter().position(|s| s.slug == slug).unwrap_or(0);
    let items = (0..5)
        .map(|k| {
            let (rating, body) = REVIEWS[(i + k) % REVIEWS.len()];
            Review {
                id: format!("{slug}-r{k}"),
                rating,
                body: Some(body.into()),
                version: SAMPLES.get(i).map(|s| s.version.to_string()),
                updated_at: Some(iso_days_ago(k as i64 * 3 + 1)),
                author: Some(AUTHORS[(i + k * 3) % AUTHORS.len()].into()),
                mine: false,
            }
        })
        .collect();
    ReviewPage { items, page: 1 }
}

/// Latest (name, version, has a build for this computer) of a sample app, for update checks.
pub fn latest(slug: &str) -> Option<(String, String, bool)> {
    let s = SAMPLES.iter().find(|s| s.slug == slug)?;
    Some((
        s.name.into(),
        s.version.into(),
        pick(&files_of(s), current_os(), current_arch()).is_some(),
    ))
}

/* ---------------- drawn images ---------------- */

fn glyph(kind: &str) -> &'static str {
    match kind {
        "windows" => {
            r#"<rect width="20" height="14" x="2" y="3" rx="2"/><line x1="8" x2="16" y1="21" y2="21"/><line x1="12" x2="12" y1="17" y2="21"/>"#
        }
        "linux" => r#"<path d="M12 19h8"/><path d="m4 17 6-6-6-6"/>"#,
        "android" => r#"<rect x="6" y="2" width="12" height="20" rx="2"/><path d="M12 18h.01"/>"#,
        "vscode-extension" => {
            r#"<path d="m18 16 4-4-4-4"/><path d="m6 8-4 4 4 4"/><path d="m14.5 4-5 16"/>"#
        }
        "firmware" => {
            r#"<path d="M12 20v2M12 2v2M17 20v2M17 2v2M2 12h2M2 17h2M2 7h2M20 12h2M20 17h2M20 7h2M7 20v2M7 2v2"/><rect x="4" y="4" width="16" height="16" rx="2"/><rect x="8" y="8" width="8" height="8" rx="1"/>"#
        }
        "web" => {
            r#"<circle cx="12" cy="12" r="10"/><path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/><path d="M2 12h20"/>"#
        }
        "mcp-server" => {
            r#"<path d="M12 22v-5"/><path d="M15 8V2"/><path d="M17 8a1 1 0 0 1 1 1v4a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1z"/><path d="M9 8V2"/>"#
        }
        "python" => {
            r#"<path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8l6 6v12a2 2 0 0 1-2 2z"/><path d="M14 2v6h6"/><path d="M10 12.5 8 15l2 2.5"/><path d="m14 12.5 2 2.5-2 2.5"/>"#
        }
        "macos" => {
            r#"<path d="M18 5a2 2 0 0 1 2 2v8.5l1.3 2.6a1 1 0 0 1-.9 1.4H3.6a1 1 0 0 1-.9-1.4L4 15.5V7a2 2 0 0 1 2-2z"/><path d="M20 16H4"/>"#
        }
        _ => {
            r#"<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16Z"/><path d="m3.3 7 8.7 5 8.7-5"/><path d="M12 22V12"/>"#
        }
    }
}

fn icon_svg(s: &Sample) -> String {
    let (a, b) = TONES[tone_of(s.slug)];
    format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="{a}"/><stop offset="1" stop-color="{b}"/></linearGradient><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#fff" stop-opacity=".28"/><stop offset=".5" stop-color="#fff" stop-opacity="0"/></linearGradient></defs><rect width="96" height="96" rx="22" fill="url(#g)"/><rect width="96" height="96" rx="22" fill="url(#s)"/><g transform="translate(24 24) scale(2)" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">{}</g></svg>"##,
        glyph(s.kind)
    )
}

/// A made-up window of the app: three layouts (dashboard, list, chart) in the app's colours.
fn shot_svg(s: &Sample, n: u32) -> String {
    let (a, b) = TONES[tone_of(s.slug)];
    let mut body = String::new();
    match n {
        1 => {
            for i in 0..3 {
                let x = 236 + i * 236;
                body += &format!(
                    r##"<rect x="{x}" y="92" width="216" height="110" rx="12" fill="#fff"/><rect x="{}" y="112" width="70" height="10" rx="5" fill="#CBD5E1"/><rect x="{}" y="138" width="{}" height="28" rx="6" fill="{}"/>"##,
                    x + 20,
                    x + 20,
                    90 + i * 20,
                    if i == 0 { a } else { "#E2E8F0" }
                );
            }
            body += &format!(
                r##"<rect x="236" y="222" width="688" height="230" rx="12" fill="#fff"/><polyline points="262,410 330,370 398,390 466,320 534,340 602,280 670,300 738,250 806,270 890,230" fill="none" stroke="{a}" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/><polyline points="262,430 330,420 398,410 466,400 534,395 602,380 670,385 738,360 806,350 890,340" fill="none" stroke="{b}" stroke-width="3" stroke-opacity=".5" stroke-linecap="round"/>"##
            );
        }
        2 => {
            for i in 0..6 {
                let y = 92 + i * 60;
                let w = 240 + (i * 53) % 220;
                body += &format!(
                    r##"<rect x="236" y="{y}" width="688" height="48" rx="10" fill="#fff"/><circle cx="264" cy="{}" r="12" fill="{}"/><rect x="290" y="{}" width="{w}" height="10" rx="5" fill="#94A3B8"/><rect x="824" y="{}" width="80" height="22" rx="11" fill="{}"/>"##,
                    y + 24,
                    if i % 2 == 0 { a } else { b },
                    y + 19,
                    y + 13,
                    if i == 1 { "#FEE2E2" } else { "#DCFCE7" }
                );
            }
        }
        _ => {
            for i in 0..12 {
                let h = 40 + ((i * 37 + s.name.len() as u32 * 11) % 260);
                body += &format!(
                    r##"<rect x="{}" y="{}" width="36" height="{h}" rx="6" fill="{}"/>"##,
                    262 + i * 54,
                    440 - h,
                    if i % 3 == 0 { b } else { a }
                );
            }
            body += r##"<rect x="236" y="92" width="688" height="370" rx="12" fill="none" stroke="#E2E8F0" stroke-width="2"/>"##;
        }
    }
    format!(
        r##"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 540"><defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="{a}"/><stop offset="1" stop-color="{b}"/></linearGradient></defs><rect width="960" height="540" fill="url(#bg)"/><rect x="20" y="20" width="920" height="500" rx="16" fill="#F1F5F9"/><rect x="20" y="20" width="920" height="44" rx="16" fill="#fff"/><rect x="20" y="48" width="920" height="16" fill="#fff"/><circle cx="48" cy="42" r="6" fill="#F87171"/><circle cx="68" cy="42" r="6" fill="#FBBF24"/><circle cx="88" cy="42" r="6" fill="#34D399"/><text x="480" y="47" text-anchor="middle" font-family="sans-serif" font-size="15" fill="#475569">{name}</text><rect x="20" y="64" width="196" height="456" fill="#E2E8F0"/><rect x="40" y="92" width="140" height="14" rx="7" fill="{a}"/><rect x="40" y="126" width="120" height="10" rx="5" fill="#94A3B8"/><rect x="40" y="152" width="100" height="10" rx="5" fill="#94A3B8"/><rect x="40" y="178" width="130" height="10" rx="5" fill="#94A3B8"/>{body}</svg>"##,
        name = s.name
    )
}

/// The SVG for a `sample:icon/<slug>` or `sample:shot/<slug>/<n>` address.
pub fn media(path: &str) -> Option<String> {
    let rest = path.strip_prefix("sample:")?;
    let mut parts = rest.split('/');
    let kind = parts.next()?;
    let slug = parts.next()?;
    let s = SAMPLES.iter().find(|s| s.slug == slug)?;
    match kind {
        "icon" => Some(icon_svg(s)),
        "shot" => Some(shot_svg(s, parts.next()?.parse().ok()?)),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tones_match_the_web_store() {
        // toneOf("fleet-flasher") in apps/web/public/ui.js
        let mut h: u32 = 0;
        for c in "fleet-flasher".chars() {
            h = h.wrapping_mul(31).wrapping_add(c as u32);
        }
        assert_eq!(tone_of("fleet-flasher"), (h % 8) as usize);
    }

    #[test]
    fn catalogue_is_consistent() {
        let list = apps(None, None);
        assert_eq!(list.total, SAMPLES.len());
        for a in &list.items {
            let d = app(&a.slug).unwrap();
            assert_eq!(d.rating.histogram.len(), 5);
            assert!(media(a.icon_url.as_deref().unwrap())
                .unwrap()
                .starts_with("<svg"));
            for s in &d.screenshots {
                assert!(media(&s.url).is_some());
            }
        }
        assert!(apps(Some("modbus"), None)
            .items
            .iter()
            .any(|a| a.slug == "modbus-lens"));
        assert!(apps(None, Some("android"))
            .items
            .iter()
            .all(|a| a.app_type == "android"));
    }
}
