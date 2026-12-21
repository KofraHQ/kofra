//! The shapes Kofra's REST API answers with (see docs/reference/api.md), as far as the desktop
//! app needs them. Every field has a default, so a newer or older store still parses.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct FileRef {
    pub id: String,
    pub file_name: String,
    pub os: String,
    pub arch: String,
    pub size: u64,
    pub sha256: Option<String>,
    pub signed: bool,
    /// Set on `match`: where to download it, relative to the store (`/download/:id`).
    pub url: Option<String>,
}

/// One app in `GET /api/v1/apps`.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSummary {
    pub slug: String,
    pub name: String,
    #[serde(rename = "type")]
    pub app_type: String,
    pub category: Option<String>,
    pub summary: String,
    pub publisher: Option<String>,
    pub version: Option<String>,
    pub channel: Option<String>,
    pub updated_at: Option<String>,
    pub first_published_at: Option<String>,
    pub icon_url: Option<String>,
    pub platforms: Vec<String>,
    #[serde(rename = "match")]
    pub matched: Option<FileRef>,
    pub downloads: u64,
    #[serde(rename = "downloads30d")]
    pub downloads_30d: u64,
    pub rating: f64,
    pub rating_count: u64,
    pub likes: u64,
    pub promoted_at: Option<String>,
    pub promo_headline: Option<String>,
    pub promo_tone: Option<u8>,
    pub locked: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppList {
    pub items: Vec<AppSummary>,
    pub total: usize,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Screenshot {
    pub id: String,
    pub caption: Option<String>,
    pub url: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Release {
    pub id: String,
    pub version: String,
    pub channel: Option<String>,
    pub state: String,
    pub notes: Option<String>,
    pub published_at: Option<String>,
    pub files: Vec<FileRef>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct HistogramBar {
    pub star: u8,
    pub count: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct RatingInfo {
    pub average: f64,
    pub count: u64,
    pub histogram: Vec<HistogramBar>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct DailyCount {
    pub day: String,
    pub n: u64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DownloadInfo {
    pub total: u64,
    pub last30_days: u64,
    pub daily: Vec<DailyCount>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LikeInfo {
    pub count: u64,
    pub liked_by_me: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct MyReview {
    pub rating: u8,
    pub body: Option<String>,
}

/// `GET /api/v1/apps/:slug`.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppDetail {
    pub slug: String,
    pub name: String,
    #[serde(rename = "type")]
    pub app_type: String,
    pub category: Option<String>,
    pub homepage: Option<String>,
    pub summary: String,
    pub description: String,
    pub publisher: Option<String>,
    pub icon_url: Option<String>,
    pub screenshots: Vec<Screenshot>,
    #[serde(rename = "match")]
    pub matched: Option<FileRef>,
    pub latest: Option<Release>,
    pub releases: Vec<Release>,
    pub rating: RatingInfo,
    pub downloads: DownloadInfo,
    pub likes: LikeInfo,
    pub my_review: Option<MyReview>,
    pub locked: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Review {
    pub id: String,
    pub rating: u8,
    pub body: Option<String>,
    pub version: Option<String>,
    pub updated_at: Option<String>,
    pub author: Option<String>,
    pub mine: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct ReviewPage {
    pub items: Vec<Review>,
    pub page: u32,
}

/// `GET /api/v1/store`: the name and theme the window takes on.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct StoreInfo {
    pub name: String,
    pub tagline: Option<String>,
    pub theme: serde_json::Value,
    pub require_sign_in: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct User {
    pub id: String,
    pub email: String,
    pub name: Option<String>,
    pub role: String,
    /// Whether the store's console on the website opens for them (admins and reviewers).
    pub console: bool,
}

/// An app this computer installed through Kofra Desktop (`installed.json`, same format as before).
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Installed {
    pub slug: String,
    pub name: String,
    pub version: String,
    pub file_name: String,
    pub method: String,
    pub installed_at: String,
    /// Where it went, so it can be opened, shown and uninstalled. Missing for apps installed before
    /// Kofra Desktop recorded it, and for installers it couldn't follow.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub place: Option<crate::places::Place>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Update {
    pub slug: String,
    pub name: String,
    pub from: String,
    pub to: String,
    pub has_build: bool,
}
