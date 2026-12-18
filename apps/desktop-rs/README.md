# Kofra Desktop (native, Rust)

A native desktop client for a Kofra store, written in Rust with [Tauri 2](https://tauri.app).
Browse a store the way you would a consumer app store, install with one click, and keep apps up
to date from the system tray.

![Home](../../docs/images/desktop-rs-home.png)

| App page | Dark mode |
| --- | --- |
| ![App page](../../docs/images/desktop-rs-app.png) | ![Dark mode](../../docs/images/desktop-rs-dark.png) |

- **Home:** a rotating spotlight of the store's featured apps, shelves for "Made for" your
  operating system, new and updated, top rated and most popular, and collections by category.
- **Apps and Categories:** every app with filters by kind and category, sorting, and colourful
  category tiles.
- **Search:** suggestions as you type (Ctrl K or `/` to focus), and full results grouped by kind.
- **App pages:** screenshots with a viewer, description, what's new, ratings with a histogram,
  reviews, likes, additional information and every download for every platform and version.
  The install button picks the right file for this computer and shows download progress.
- **Library:** what you installed, updates (checked at start and every six hours), update all,
  and the downloads folder.
- **Settings:** store, sign-in, light, dark or system theme, and about.

It speaks the same API as the web store, keeps installs in the same `installed.json` format as
the earlier Electron version, and imports that version's settings the first time it runs.

## Why Tauri

- **Rust does the work.** Every network call, download, SHA-256 check, installer run and the
  update loop are in Rust (`src-tauri/src`). The window only draws.
- **Small and fast.** It uses the operating system's own webview (WebView2, WebKitGTK, WKWebView)
  instead of shipping Chromium: a release build is a few MB, not 100+.
- **Mature and cross-platform.** Tauri 2 is stable, widely used, and builds MSI and setup .exe,
  .deb and AppImage, and .dmg installers from one config.
- **A polished UI is realistic.** Layered surfaces, blur, motion and dark mode are plain CSS. Pure
  Rust toolkits (egui, iced, Slint) can do it, but would take far more custom drawing to look this
  finished today.

## Build and run

You need Rust (stable) and, on Linux, the webview libraries:

```sh
# Debian or Ubuntu
sudo apt install libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libxdo-dev libssl-dev
```

Windows needs WebView2 (already on Windows 10 and 11) and the MSVC build tools. macOS needs the
Xcode command line tools.

```sh
cd apps/desktop-rs/src-tauri
cargo run                 # run it
cargo test                # unit tests

cargo install tauri-cli --version "^2" --locked
cargo tauri build         # installers in target/release/bundle
cargo tauri build --bundles deb,appimage   # or pick some
```

There's no Node or bundler step: the window is plain HTML, CSS and JavaScript modules in `ui/`.

On first start it asks for your store's address. **Explore sample apps** shows 14 built-in sample
apps with simulated installs, so you can try it without a store.

| Variable | Effect |
| --- | --- |
| `KOFRA_NO_TRAY=1` | Quit when the window closes instead of staying in the tray. |

Settings, the install list and downloads live in the app's data folder (for example
`~/.local/share/dev.kofra.desktop` on Linux, `%APPDATA%\dev.kofra.desktop` on Windows).

## Layout

```
src-tauri/src/
  lib.rs        commands the window calls, tray, update loop
  api.rs        Kofra API client (bearer token, problem+json errors, media)
  installer.rs  download with SHA-256 check, run the right installer per OS, installed.json
  platform.rs   OS and CPU detection, picking the right file, version compare
  selfupdate.rs Kofra Desktop updating itself through the store, with signed updates
  settings.rs   settings, recent stores, importing the Electron app's settings
  mock.rs       sample apps for "Explore sample apps"
  model.rs      API types
ui/
  index.html, styles.css, js/core.js, js/pages.js, js/main.js
```

## Notes on the API

The client uses `/api/v1/store`, `/apps`, `/apps/:slug`, reviews, likes, the device sign-in flow
(`/auth/device`) and password sign-in (`/auth/token`). A few things have no endpoint yet and are
handled in the client:

- **Categories:** there's no list of categories; they're built from each app's `category`.
- **Update checks:** there's no batch endpoint, so updates are one `/apps/:slug` call per
  installed app.
- **Uninstall:** the store has no notion of it; Library's remove only stops tracking an app.

## Licences

MIT, like the rest of Kofra. The Geist font (SIL Open Font License, `ui/fonts/GEIST-LICENSE.txt`)
and Lucide icons (ISC) are bundled.
