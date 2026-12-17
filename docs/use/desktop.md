# Kofra Desktop

Kofra Desktop is the store as an app on your computer. It installs apps in one click, keeps
them up to date, and lists what you installed. It's optional: the store works in any browser.

![Kofra Desktop showing an installed app with an update](../images/desktop.png){.shot}

## Download

Get it from the store's **Kofra Desktop** page (in the sidebar), or from the
[Download page](/download), which picks the file for your system:

| System | File |
| --- | --- |
| Windows 10/11 (x64 and ARM64) | `kofra-desktop-<version>-win-….exe` |
| Ubuntu, Debian | `kofra-desktop-<version>-linux-amd64.deb` |
| Other Linux | `kofra-desktop-<version>-linux-x86_64.AppImage` |
| macOS (Apple silicon and Intel) | `kofra-desktop-<version>-mac-universal.dmg` |

Admins can point the store's download page at an internal copy with
[`KOFRA_DESKTOP_URL`](/configure/settings#kofra-desktop).

::: warning Some builds may be unsigned
Release builds are signed on Windows and notarised on macOS only when the project's maintainers have
set up signing certificates. If a build isn't signed, Windows SmartScreen may ask you to confirm
(**More info → Run anyway**), and on macOS right-click the app and choose **Open** the first time.
Check the file against `SHA256SUMS` on the release page either way.
:::

## Connect to your store

The first time it starts, Kofra Desktop asks for your store's address, for example
`https://apps.example.com`. The store's **Kofra Desktop** page shows the address to copy. Then
sign in with your usual account. To switch stores later, use the tray icon → **Change store…**.

The window only shows your store: links to other websites open in your browser.

## Installing apps

In Kofra Desktop, download buttons say **Install**. When you choose it, Kofra Desktop:

1. downloads the file for your computer, with your store session;
2. checks its size and **SHA-256** against the store while downloading. A file that doesn't
   match is deleted and never opened;
3. installs it in the way that suits the file:

| File | What happens |
| --- | --- |
| `.msi` (Windows) | `msiexec /i … /passive /norestart`: a progress window, no questions. You're told if a restart is needed |
| `.exe` (Windows) | The installer runs as normal |
| `.deb` (Ubuntu, Debian) | `pkexec apt-get install -y`: your system asks for your password |
| `.rpm` (Fedora, openSUSE) | `pkexec dnf install -y` or `zypper install` |
| `.AppImage` | Copied to `~/Applications` and made executable |
| `.vsix` | Installed straight into VS Code (or Insiders, VSCodium, Cursor) with its own `--install-extension`, after the checksum is verified. VS Code may show a **Reload** button. With no editor found, the file opens with whatever handles `.vsix` |
| `.dmg`, `.pkg`, `.msix`, `.appx`, `.apk` | Opened with the system's installer |
| Anything else | Saved and shown in its folder |

If `pkexec` isn't available, `.deb` and `.rpm` files open in the software centre instead.

## Installed apps and updates

**Installed** (in the sidebar, only in Kofra Desktop) lists apps you installed through it, with
the installed and latest versions. **Update** installs the newest version; **Update all** appears
when several apps have updates. **Remove from list** stops tracking an app (it doesn't uninstall it).

Kofra Desktop checks for updates when it starts and every six hours, and shows a notification
when there are some. Closing the window keeps it running in the tray; use the tray menu to
check now, open **Installed apps**, or quit.

## Kofra Desktop updates itself

Kofra Desktop updates itself from the project's GitHub releases. To turn that off, for example
when you deploy it with your own tools, start it with the environment variable
`KOFRA_DESKTOP_NO_SELF_UPDATE=1`.

## Where things are kept

In the app's data folder (`%APPDATA%\Kofra` on Windows, `~/Library/Application Support/Kofra`
on macOS, `~/.config/Kofra` on Linux):

| File | Contents |
| --- | --- |
| `settings.json` | The store address |
| `installed.json` | What you installed, which version and how |
| `downloads/` | Downloaded installers |

## Deploying to many computers

- **Windows:** the installer accepts `/S` for a silent install, per user. Pre-seed the store
  address by placing a `settings.json` containing `{"storeUrl": "https://apps.example.com"}`
  in `%APPDATA%\Kofra`.
- **Linux:** install the `.deb` with your configuration management and pre-seed
  `~/.config/Kofra/settings.json` in the same way.

## The native version (preview)

A native Kofra Desktop written in Rust is in
[`apps/desktop-rs`](https://github.com/vineetjk/kofra/tree/main/apps/desktop-rs). It has its own
store layout (a featured spotlight, shelves, categories, app pages with screenshots and reviews,
and a Library with updates), uses the system's webview instead of bundling Chromium, and reads the
same `settings.json` above the first time it runs. Its installers are built by the
`kofra-desktop-rs` workflow; see its README for building it yourself.
