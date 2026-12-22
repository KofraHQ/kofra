# Kofra Desktop

Kofra Desktop is the store as an app on your computer. It installs apps in one click, keeps
them up to date, and lists what you installed. It's optional: the store works in any browser.

![Kofra Desktop showing the store with a featured app and shelves of apps](../images/desktop-rs-home.png){.shot}

## Download

Get it from the store's **Kofra Desktop** page (in the sidebar), or from the
[Download page](/download), which picks the file for your system:

| System | File |
| --- | --- |
| Windows 10/11 (x64 and ARM64) | `kofra-desktop-<version>-win-….exe`, or the `.msi` for x64 |
| Ubuntu, Debian | `kofra-desktop-<version>-linux-amd64.deb` |
| Other Linux | `kofra-desktop-<version>-linux-x86_64.AppImage` |
| macOS (Apple silicon and Intel) | `kofra-desktop-<version>-mac-universal.dmg` |

Admins can point the store's download page at an internal copy with
[`KOFRA_DESKTOP_URL`](/configure/settings#kofra-desktop).

::: warning Builds are unsigned for now
Kofra Desktop's installers aren't code-signed yet. Until they are, Windows SmartScreen may ask you to confirm
(**More info → Run anyway**). On macOS, install with Homebrew (`brew install vineetjk/tap/kofra-desktop`) or the
one-line script so the first launch isn't blocked, or choose **Open Anyway** in **System Settings → Privacy &
Security**; see [Install on macOS](/download#install-on-macos).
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

### Open and uninstall

Once an app is installed, its button says **Open**, on its page and on its card, and **…** beside it on the app's
page has **Install again**, **Show where it's installed** and **Uninstall**. Kofra Desktop knows where an app went
from what its installer left behind:

| Installed from | Open | Uninstall |
| --- | --- | --- |
| Windows `.msi` or setup `.exe` | The program in its entry in Windows' list of installed programs | `msiexec /x` for an MSI, otherwise the uninstaller the app registered with Windows. Windows asks for permission where it needs to |
| Linux `.deb` or `.rpm` | The app's entry in the apps menu | The package manager (`apt-get`, `dnf` or `zypper`), through the system's password prompt |
| Linux AppImage | The AppImage in `~/Applications` | Deletes it |
| macOS disk image or `.pkg` | The app in Applications with the app's name, once you've finished installing it | Moves it to the Trash |

**Uninstall** asks first, then stops tracking the app. Apps that came with extra parts, such as a `.pkg` that installed
files elsewhere, may leave some behind. Where Kofra Desktop can't tell where an app went, the button says
**Installed** and **Uninstall** isn't offered.

Kofra Desktop checks for updates when it starts and every six hours, and shows a notification
when there are some. Closing the window keeps it running in the tray; use the tray menu to
check now, open **Installed apps**, or quit.

## New versions of Kofra Desktop

Kofra Desktop updates itself through the store it's connected to. It asks when it starts, every six
hours and when you choose **Check for updates** in the tray or **Settings → Check now**. When a new
version is out, a bar at the top of the window offers **Restart to update**: Kofra downloads it,
installs it and opens again.

The store fetches each new version once and passes it on, so computers that can't reach GitHub still
get updates. Every update is signed when it's built, and Kofra Desktop checks that signature, and
the version it was signed for, before installing anything. An update that doesn't match is not
installed.

Kofra Desktop keeps the installer kind you chose: a copy installed with the setup `.exe` is updated
with the setup `.exe`, one installed from the `.msi` with the `.msi`. Copies installed with the Linux
`.deb` ask for your password to install the update.

Admins can turn this off with [`KOFRA_DESKTOP_UPDATES`](/configure/settings#kofra-desktop), or point
the store at an internal copy of the update files with `KOFRA_DESKTOP_UPDATE_URL`. Builds made from
source don't update themselves.

On Windows you can also install and update Kofra Desktop with WinGet:

```sh
winget install Kofra.KofraDesktop
```

## Where things are kept

In the app's data folder (`%APPDATA%\dev.kofra.desktop` on Windows,
`~/Library/Application Support/dev.kofra.desktop` on macOS, `~/.local/share/dev.kofra.desktop` on Linux):

| File | Contents |
| --- | --- |
| `settings.json` | The store address, recent stores and your sign-in |
| `installed.json` | What you installed, which version and how |
| `downloads/` | Downloaded installers |

## Deploying to many computers

- **Windows:** the setup `.exe` accepts `/S` for a silent install, per user; the `.msi` installs with
  `msiexec /i kofra-desktop-<version>-win-x64.msi /qn`. Pre-seed the store address by placing a
  `settings.json` containing `{"storeUrl": "https://apps.example.com"}` in `%APPDATA%\dev.kofra.desktop`.
- **Linux:** install the `.deb` with your configuration management and pre-seed
  `~/.local/share/dev.kofra.desktop/settings.json` in the same way.

## Uninstall

- **Windows:** **Settings → Apps → Kofra Desktop → Uninstall**.
- **macOS:** quit Kofra Desktop, then drag it from **Applications** to the Bin.
- **Ubuntu, Debian:** `sudo apt remove kofra-desktop`.
- **AppImage:** delete the `.AppImage` file.

Apps you installed through Kofra Desktop stay installed; remove them the usual way for your
system. Your settings and downloaded installers stay in the data folder above; delete it to
remove them too.

## Moving from the earlier version

Kofra Desktop used to be an Electron app, which kept its files in a `Kofra` folder (`%APPDATA%\Kofra`,
`~/Library/Application Support/Kofra`, `~/.config/Kofra`). The first time the current version starts,
it copies the store address and the installed apps list from there, so nothing needs setting up again.
The earlier version doesn't update to this one by itself: install this one, then uninstall the old one.
