//! Kofra Desktop: the store as a desktop app. The window draws the interface (ui/); everything that
//! talks to the store, touches files or runs installers happens here, in Rust, behind the commands
//! below. The window can call nothing else.

mod api;
mod installer;
mod mock;
mod model;
mod places;
mod platform;
mod selfupdate;
mod settings;

use api::Client;
use base64::Engine;
use installer::{Installer, Job, Progress};
use model::*;
use serde::Serialize;
use settings::Settings;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent};
use tauri_plugin_opener::OpenerExt;

const CHECK_EVERY: Duration = Duration::from_secs(6 * 60 * 60);
const MEDIA_CACHE_MAX: usize = 400;

struct AppState {
    data_dir: PathBuf,
    settings: Mutex<Settings>,
    media: Mutex<HashMap<String, String>>,
    busy: Mutex<HashSet<String>>,
}

impl AppState {
    fn settings(&self) -> Settings {
        self.settings.lock().unwrap().clone()
    }

    fn update(&self, f: impl FnOnce(&mut Settings)) -> Result<Settings, String> {
        let mut s = self.settings.lock().unwrap();
        f(&mut s);
        s.save(&self.data_dir)
            .map_err(|e| format!("Couldn't save settings: {e}"))?;
        Ok(s.clone())
    }

    fn client(&self) -> Result<Client, String> {
        let s = self.settings();
        let url = s.store_url.ok_or("Connect to a store first")?;
        Ok(Client::new(&url, s.token))
    }

    /// Reads who is signed in from the store, so roles changed on the website show up here.
    /// Kept as it was when the store can't be reached.
    async fn refresh_user(&self) -> Settings {
        if let Ok(client) = self.client() {
            if let Ok(Some(user)) = client.me().await {
                if let Ok(s) = self.update(|s| s.user = Some(user)) {
                    return s;
                }
            }
        }
        self.settings()
    }

    fn demo(&self) -> bool {
        let s = self.settings.lock().unwrap();
        s.demo && s.store_url.is_none()
    }

    fn installer(&self) -> Installer {
        Installer::new(&self.data_dir)
    }
}

/* ---------------- what the window learns at start ---------------- */

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Boot {
    version: &'static str,
    os: &'static str,
    arch: &'static str,
    mode: &'static str,
    store_url: Option<String>,
    user: Option<User>,
    recent: Vec<settings::Recent>,
    appearance: String,
    /// Whether this build can update itself (release builds carry the update signing key).
    self_update: bool,
}

fn boot_of(s: &Settings) -> Boot {
    Boot {
        version: env!("CARGO_PKG_VERSION"),
        os: platform::current_os(),
        arch: platform::current_arch(),
        mode: if s.store_url.is_some() {
            "store"
        } else if s.demo {
            "samples"
        } else {
            "connect"
        },
        store_url: s.store_url.clone(),
        user: s.user.clone(),
        recent: s.recent.clone(),
        appearance: s.appearance.clone().unwrap_or_else(|| "system".into()),
        self_update: selfupdate::enabled(),
    }
}

#[tauri::command]
fn boot(state: State<'_, AppState>) -> Boot {
    boot_of(&state.settings())
}

#[tauri::command]
async fn store_info(state: State<'_, AppState>) -> Result<StoreInfo, String> {
    if state.demo() {
        return Ok(StoreInfo {
            name: "Kofra".into(),
            tagline: Some("Sample apps".into()),
            ..Default::default()
        });
    }
    let client = state.client()?;
    let store = client.store().await?;
    // A token that was revoked or ran out: sign out quietly so the window offers sign-in again.
    if state.settings().token.is_some() {
        match client.me().await {
            Ok(None) => {
                let _ = state.update(|s| {
                    s.token = None;
                    s.user = None;
                });
            }
            Ok(Some(user)) => {
                let _ = state.update(|s| s.user = Some(user));
            }
            Err(_) => {}
        }
    }
    Ok(store)
}

#[tauri::command]
async fn connect(state: State<'_, AppState>, url: String) -> Result<Boot, String> {
    let base = settings::normalise_store_url(&url)?;
    let store = Client::new(&base, None).store().await.map_err(|e| {
        if e.starts_with("Couldn't reach") {
            e
        } else {
            format!("That address didn't answer like a Kofra store. {e}")
        }
    })?;
    let name = if store.name.is_empty() {
        "Kofra".to_string()
    } else {
        store.name
    };
    let s = state.update(|s| {
        if s.store_url.as_deref() != Some(base.as_str()) {
            s.token = None;
            s.user = None;
        }
        s.store_url = Some(base.clone());
        s.demo = false;
        s.remember(&base, &name);
    })?;
    state.media.lock().unwrap().clear();
    Ok(boot_of(&s))
}

#[tauri::command]
fn use_samples(state: State<'_, AppState>) -> Result<Boot, String> {
    let s = state.update(|s| {
        s.store_url = None;
        s.token = None;
        s.user = None;
        s.demo = true;
    })?;
    Ok(boot_of(&s))
}

#[tauri::command]
fn disconnect(state: State<'_, AppState>) -> Result<Boot, String> {
    let s = state.update(|s| {
        s.store_url = None;
        s.token = None;
        s.user = None;
        s.demo = false;
    })?;
    state.media.lock().unwrap().clear();
    Ok(boot_of(&s))
}

#[tauri::command]
fn set_appearance(state: State<'_, AppState>, appearance: String) -> Result<(), String> {
    let value = match appearance.as_str() {
        "light" | "dark" | "system" => appearance,
        _ => return Err("Unknown appearance".into()),
    };
    state.update(|s| s.appearance = Some(value)).map(|_| ())
}

/* ---------------- signing in ---------------- */

#[tauri::command]
async fn sign_in(
    state: State<'_, AppState>,
    username: String,
    password: String,
) -> Result<Boot, String> {
    let grant = state.client()?.sign_in(&username, &password).await?;
    let token = grant.token.ok_or("The store didn't send a sign-in token")?;
    state.update(|s| {
        s.token = Some(token);
        s.user = grant.user;
    })?;
    state.media.lock().unwrap().clear();
    let s = state.refresh_user().await;
    Ok(boot_of(&s))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DeviceSignIn {
    device_code: String,
    user_code: String,
    verification_url: String,
    interval: u64,
    expires_in: u64,
}

/// Single sign-on and everything else: the browser approves a short code and this app collects a token.
#[tauri::command]
async fn sign_in_browser(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<DeviceSignIn, String> {
    let client = state.client()?;
    let d = client.device_start().await?;
    let path = if d.verification_path.starts_with('/') {
        d.verification_path.clone()
    } else {
        "/connect".into()
    };
    let verification_url = format!(
        "{}{}?code={}",
        client.base,
        path,
        api::urlencode(&d.user_code)
    );
    let _ = app.opener().open_url(&verification_url, None::<&str>);
    Ok(DeviceSignIn {
        device_code: d.device_code,
        user_code: d.user_code,
        verification_url,
        interval: d.interval.max(2),
        expires_in: d.expires_in,
    })
}

#[tauri::command]
async fn sign_in_poll(
    state: State<'_, AppState>,
    device_code: String,
) -> Result<serde_json::Value, String> {
    let grant = state.client()?.device_poll(&device_code).await?;
    match (grant.status.as_deref(), grant.token) {
        (Some("approved"), Some(token)) => {
            state.update(|s| {
                s.token = Some(token);
                s.user = grant.user;
            })?;
            state.media.lock().unwrap().clear();
            let s = state.refresh_user().await;
            Ok(serde_json::json!({ "status": "approved", "boot": boot_of(&s) }))
        }
        (status, _) => Ok(serde_json::json!({ "status": status.unwrap_or("pending") })),
    }
}

#[tauri::command]
fn sign_out(state: State<'_, AppState>) -> Result<Boot, String> {
    let s = state.update(|s| {
        s.token = None;
        s.user = None;
    })?;
    state.media.lock().unwrap().clear();
    Ok(boot_of(&s))
}

/* ---------------- the catalogue ---------------- */

#[tauri::command]
async fn list_apps(
    state: State<'_, AppState>,
    q: Option<String>,
    kind: Option<String>,
) -> Result<AppList, String> {
    if state.demo() {
        return Ok(mock::apps(q.as_deref(), kind.as_deref()));
    }
    state.client()?.apps(q.as_deref(), kind.as_deref()).await
}

async fn fetch_detail(state: &AppState, slug: &str) -> Result<AppDetail, String> {
    if state.demo() {
        return mock::app(slug);
    }
    state.client()?.app(slug).await
}

#[tauri::command]
async fn app_detail(state: State<'_, AppState>, slug: String) -> Result<AppDetail, String> {
    fetch_detail(&state, &slug).await
}

#[tauri::command]
async fn app_reviews(
    state: State<'_, AppState>,
    slug: String,
    page: Option<u32>,
) -> Result<ReviewPage, String> {
    if state.demo() {
        return Ok(mock::reviews(&slug));
    }
    state.client()?.reviews(&slug, page.unwrap_or(1)).await
}

#[tauri::command]
async fn submit_review(
    state: State<'_, AppState>,
    slug: String,
    rating: u8,
    body: String,
) -> Result<(), String> {
    if !(1..=5).contains(&rating) {
        return Err("Pick one to five stars".into());
    }
    if state.demo() {
        return Err("Connect to your store to write reviews".into());
    }
    state
        .client()?
        .put_review(&slug, rating, body.trim())
        .await
        .map(|_| ())
}

#[tauri::command]
async fn set_like(state: State<'_, AppState>, slug: String, liked: bool) -> Result<(), String> {
    if state.demo() {
        return Ok(());
    }
    state.client()?.set_like(&slug, liked).await.map(|_| ())
}

/// An icon or screenshot as a data: URL, fetched with the sign-in token and kept for the session.
#[tauri::command]
async fn media(state: State<'_, AppState>, path: String) -> Result<String, String> {
    if let Some(hit) = state.media.lock().unwrap().get(&path) {
        return Ok(hit.clone());
    }
    let url = if let Some(svg) = mock::media(&path) {
        format!(
            "data:image/svg+xml;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(svg)
        )
    } else {
        let (bytes, kind) = state.client()?.media(&path).await?;
        // SVG from a store could carry script; only raster images are shown from the network.
        if kind.contains("svg") {
            return Err("SVG images from the store aren't shown".into());
        }
        format!(
            "data:{kind};base64,{}",
            base64::engine::general_purpose::STANDARD.encode(bytes)
        )
    };
    let mut cache = state.media.lock().unwrap();
    if cache.len() > MEDIA_CACHE_MAX {
        cache.clear();
    }
    cache.insert(path, url.clone());
    Ok(url)
}

/* ---------------- installing ---------------- */

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProgressEvent {
    slug: String,
    stage: &'static str,
    progress: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct InstallResult {
    result: String,
    installed: Installed,
}

struct Busy<'a> {
    state: &'a AppState,
    slug: String,
}
impl Drop for Busy<'_> {
    fn drop(&mut self) {
        self.state.busy.lock().unwrap().remove(&self.slug);
    }
}

/// Installs an app: the file for this computer, or `file_id` when someone picked another build.
#[tauri::command]
async fn install(
    app: AppHandle,
    state: State<'_, AppState>,
    slug: String,
    file_id: Option<String>,
) -> Result<InstallResult, String> {
    if !state.busy.lock().unwrap().insert(slug.clone()) {
        return Err("That app is already being installed".into());
    }
    let _busy = Busy {
        state: &*state,
        slug: slug.clone(),
    };
    let emit = {
        let app = app.clone();
        let slug = slug.clone();
        move |p: Progress| {
            let _ = app.emit(
                "install-progress",
                ProgressEvent {
                    slug: slug.clone(),
                    stage: p.stage,
                    progress: p.progress,
                },
            );
        }
    };

    let detail = fetch_detail(&state, &slug).await?;
    let (release, file) = choose_file(&detail, file_id.as_deref())?;
    let job = Job {
        slug: detail.slug.clone(),
        name: detail.name.clone(),
        version: release.version.clone(),
        file_name: file.file_name.clone(),
        size: file.size,
        sha256: file.sha256.clone(),
    };
    let installer = state.installer();

    if state.demo() {
        // Sample apps aren't real installers: show the steps, record it, run nothing.
        for i in 1..=25 {
            tokio::time::sleep(Duration::from_millis(70)).await;
            emit(Progress {
                stage: "download",
                progress: i as f64 / 25.0,
            });
        }
        emit(Progress {
            stage: "install",
            progress: 1.0,
        });
        tokio::time::sleep(Duration::from_millis(600)).await;
        let installed = installer.record(&job, "sample", None)?;
        let _ = app.emit("installed-changed", ());
        return Ok(InstallResult {
            result: "installed".into(),
            installed,
        });
    }

    let client = state.client()?;
    let url = file
        .url
        .clone()
        .unwrap_or_else(|| format!("/download/{}", file.id));
    let res = client
        .get(&url)?
        .send()
        .await
        .map_err(|_| "Couldn't reach the store to download the file".to_string())?;
    emit(Progress {
        stage: "download",
        progress: 0.0,
    });
    let path = installer.download(res, &job, &emit).await?;
    emit(Progress {
        stage: "install",
        progress: 1.0,
    });
    let before = places::before();
    let result = installer::run_installer(&path).await?;
    let place = places::after(&path, &job.name, result, &before);
    let installed = installer.record(&job, result, place)?;
    let _ = app.emit("installed-changed", ());
    let app2 = app.clone();
    tauri::async_runtime::spawn(async move {
        let _ = refresh_updates(&app2).await;
    });
    Ok(InstallResult {
        result: result.into(),
        installed,
    })
}

fn choose_file<'a>(
    d: &'a AppDetail,
    file_id: Option<&str>,
) -> Result<(&'a Release, &'a FileRef), String> {
    if d.locked {
        return Err("You don't have access to this app yet".into());
    }
    if let Some(id) = file_id {
        for r in &d.releases {
            if let Some(f) = r.files.iter().find(|f| f.id == id) {
                return Ok((r, f));
            }
        }
        return Err("That file is no longer in the store".into());
    }
    let latest = d
        .latest
        .as_ref()
        .ok_or("This app has no published release yet")?;
    let m = d
        .matched
        .as_ref()
        .ok_or("There's no build of this app for your computer. Pick one under All downloads.")?;
    let f = latest.files.iter().find(|f| f.id == m.id).unwrap_or(m);
    Ok((latest, f))
}

#[tauri::command]
fn installed(state: State<'_, AppState>) -> Vec<Installed> {
    let mut list: Vec<Installed> = state
        .installer()
        .installed()
        .into_values()
        .map(|mut i| {
            // Apps installed before places were recorded, or finished by hand (a Mac disk image), by name.
            if i.place.is_none() && i.method != "sample" {
                i.place = places::find(&i.name);
            }
            i
        })
        .collect();
    list.sort_by(|a, b| b.installed_at.cmp(&a.installed_at));
    list
}

/// Where an installed app lives: as recorded when it was installed, else found by its name.
fn place_of(state: &AppState, slug: &str) -> Result<places::Place, String> {
    let item = state
        .installer()
        .installed()
        .remove(slug)
        .ok_or("Kofra Desktop didn't install this app")?;
    item.place
        .or_else(|| places::find(&item.name))
        .ok_or_else(|| "Kofra Desktop doesn't know where this app was installed".into())
}

#[tauri::command]
fn open_app(state: State<'_, AppState>, slug: String) -> Result<(), String> {
    places::open(&place_of(&state, &slug)?)
}

#[tauri::command]
fn show_app(state: State<'_, AppState>, slug: String) -> Result<(), String> {
    places::show(&place_of(&state, &slug)?)
}

/// Uninstalls an app, then stops tracking it.
#[tauri::command]
async fn uninstall_app(
    app: AppHandle,
    state: State<'_, AppState>,
    slug: String,
) -> Result<(), String> {
    let place = place_of(&state, &slug)?;
    places::uninstall(&place).await?;
    state.installer().forget(&slug)?;
    let _ = app.emit("installed-changed", ());
    let app2 = app.clone();
    tauri::async_runtime::spawn(async move {
        let _ = refresh_updates(&app2).await;
    });
    Ok(())
}

#[tauri::command]
fn forget(app: AppHandle, state: State<'_, AppState>, slug: String) -> Result<(), String> {
    state.installer().forget(&slug)?;
    let _ = app.emit("installed-changed", ());
    Ok(())
}

#[tauri::command]
fn open_downloads(state: State<'_, AppState>) -> Result<(), String> {
    let dir = state.installer().downloads_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    installer::open_path(&dir)
}

async fn compute_updates(state: &AppState) -> Result<Vec<Update>, String> {
    let registry = state.installer().installed();
    let mut latest = BTreeMap::new();
    if state.demo() {
        for slug in registry.keys() {
            if let Some(l) = mock::latest(slug) {
                latest.insert(slug.clone(), l);
            }
        }
    } else if !registry.is_empty() {
        let client = state.client()?;
        for slug in registry.keys() {
            // Offline or removed apps are tried again next time.
            if let Ok(d) = client.app(slug).await {
                if let Some(v) = d.latest.as_ref().map(|r| r.version.clone()) {
                    latest.insert(slug.clone(), (d.name.clone(), v, d.matched.is_some()));
                }
            }
        }
    }
    Ok(Installer::updates(&registry, &latest))
}

async fn refresh_updates(app: &AppHandle) -> Result<Vec<Update>, String> {
    let state = app.state::<AppState>();
    let updates = compute_updates(&state).await?;
    if let Some(tray) = app.tray_by_id("kofra") {
        let tip = match updates.len() {
            0 => "Kofra".to_string(),
            1 => format!("Kofra: {} {} is available", updates[0].name, updates[0].to),
            n => format!("Kofra: {n} updates available"),
        };
        let _ = tray.set_tooltip(Some(tip));
    }
    let _ = app.emit("updates", &updates);
    Ok(updates)
}

#[tauri::command]
async fn check_updates(app: AppHandle) -> Result<Vec<Update>, String> {
    check_self_update(&app);
    refresh_updates(&app).await
}

/// Looks for a new version of Kofra Desktop itself, in the background.
fn check_self_update(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let store = app.state::<AppState>().settings().store_url;
        selfupdate::check(&app, store).await;
    });
}

/// The new version of Kofra Desktop found by the last check, if any.
#[tauri::command]
async fn self_update_check(app: AppHandle) -> Option<selfupdate::SelfUpdate> {
    let store = app.state::<AppState>().settings().store_url;
    selfupdate::check(&app, store).await
}

/// Installs the new version of Kofra Desktop and restarts into it.
#[tauri::command]
async fn self_update_install(app: AppHandle) -> Result<(), String> {
    selfupdate::install(app).await
}

/// Opens a web page in the default browser. Only http and https.
#[tauri::command]
fn open_external(app: AppHandle, url: String) -> Result<(), String> {
    let u = url::Url::parse(&url).map_err(|_| "Not a web address".to_string())?;
    if u.scheme() != "https" && u.scheme() != "http" {
        return Err("Only web pages can be opened".into());
    }
    app.opener()
        .open_url(u.as_str(), None::<&str>)
        .map_err(|e| e.to_string())
}

/* ---------------- window, tray and start-up ---------------- */

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Open Kofra", true, None::<&str>)?;
    let library = MenuItem::with_id(app, "library", "Library and updates", true, None::<&str>)?;
    let check = MenuItem::with_id(app, "check", "Check for updates", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit Kofra", true, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[
            &open,
            &library,
            &check,
            &PredefinedMenuItem::separator(app)?,
            &quit,
        ],
    )?;
    let mut tray = TrayIconBuilder::with_id("kofra")
        .tooltip("Kofra")
        .menu(&menu)
        .show_menu_on_left_click(false);
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.on_menu_event(|app, event| match event.id.as_ref() {
        "open" => show_main(app),
        "library" => {
            show_main(app);
            let _ = app.emit("navigate", "#/library");
        }
        "check" => {
            let app = app.clone();
            check_self_update(&app);
            tauri::async_runtime::spawn(async move {
                let _ = refresh_updates(&app).await;
            });
        }
        "quit" => app.exit(0),
        _ => {}
    })
    .on_tray_icon_event(|tray, event| {
        if let TrayIconEvent::Click {
            button: MouseButton::Left,
            button_state: MouseButtonState::Up,
            ..
        } = event
        {
            show_main(tray.app_handle());
        }
    })
    .build(app)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let data_dir = app.path().app_data_dir()?;
            if let Ok(config) = app.path().config_dir() {
                settings::import_legacy(&config.join("Kofra"), &data_dir);
            }
            let settings = Settings::load(&data_dir);
            app.manage(AppState {
                data_dir,
                settings: Mutex::new(settings),
                media: Mutex::new(HashMap::new()),
                busy: Mutex::new(HashSet::new()),
            });
            app.manage(selfupdate::Pending::default());

            // Some Linux desktops have no tray; the app then quits when its window closes.
            let has_tray =
                build_tray(app.handle()).is_ok() && std::env::var_os("KOFRA_NO_TRAY").is_none();
            if let Some(w) = app.get_webview_window("main") {
                let w2 = w.clone();
                w.on_window_event(move |e| {
                    if let WindowEvent::CloseRequested { api, .. } = e {
                        // Keep running in the tray, so update checks continue.
                        if has_tray {
                            api.prevent_close();
                            let _ = w2.hide();
                        }
                    }
                });
                let _ = w.show();
            }

            let handle = app.handle().clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_secs(15)).await;
                loop {
                    check_self_update(&handle);
                    let _ = refresh_updates(&handle).await;
                    tokio::time::sleep(CHECK_EVERY).await;
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            boot,
            store_info,
            connect,
            use_samples,
            disconnect,
            set_appearance,
            sign_in,
            sign_in_browser,
            sign_in_poll,
            sign_out,
            list_apps,
            app_detail,
            app_reviews,
            submit_review,
            set_like,
            media,
            install,
            installed,
            forget,
            open_app,
            show_app,
            uninstall_app,
            open_downloads,
            check_updates,
            self_update_check,
            self_update_install,
            open_external
        ])
        .run(tauri::generate_context!())
        .expect("error while running Kofra");
}
