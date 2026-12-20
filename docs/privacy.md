---
title: Privacy
description: What Kofra Desktop, Kofra for VS Code and the Kofra server send, where it goes and what they keep.
---

# Privacy

Kofra is self-hosted. Kofra Desktop and Kofra for VS Code only talk to the Kofra store that you, or your
organisation, connect them to. Nothing is sent to the Kofra project, its maintainer or any analytics or
advertising service, and none of the apps include telemetry.

The organisation that runs a store decides who can use it and how long it keeps what it records. Questions
about a store's data go to that organisation.

## Kofra Desktop

**What it sends to your store**

- **Your sign-in.** When you sign in, Kofra Desktop gets a read-only token from the store, by your username and
  password or in the browser through the store's single sign-on. It sends that token with each request.
- **Browsing.** It asks the store for its apps, app pages, icons, screenshots and reviews, like a web browser.
- **Downloads.** When you install or update an app, it downloads the file from the store. The store records
  the download with your account and your operating system, which it uses for install counts.
- **Your computer's system.** Each request says the Kofra Desktop version, operating system and processor
  type (for example `KofraDesktop/0.6.0 (windows; x64)`), so the store offers the right installer.
- **Update checks.** It asks the store whether a newer Kofra Desktop is out, sending its version, system and
  installer type. The store answers from the latest Kofra release and passes the update file on. Kofra
  Desktop itself doesn't contact GitHub or any other server.
- **Reviews and likes**, only when you write or give one.

**What it keeps on your computer**, in its data folder (`%APPDATA%\dev.kofra.desktop` on Windows,
`~/Library/Application Support/dev.kofra.desktop` on macOS, `~/.local/share/dev.kofra.desktop` on Linux):

| File | Contents |
| --- | --- |
| `settings.json` | The store address, up to five recent stores, your sign-in token, and your name, email and role on that store |
| `installed.json` | The apps you installed through it, with their versions |
| `downloads/` | The installers it downloaded |

It writes no log files. **Sign out** removes the token and your account details from `settings.json`. Uninstalling Kofra Desktop
leaves the data folder; delete it to remove everything.

## Kofra for VS Code

The extension talks only to the store set in its settings. It sends your sign-in, asks for extensions and
updates, and downloads the ones you install. Your sign-in token is kept in VS Code's secret storage, and the
store address and your name in VS Code's own extension storage. **Sign out** deletes the token on the store
and in VS Code.

## The Kofra server

A store keeps what it needs to work: accounts (name, email, username, team and role), apps and their files,
downloads (who, which file, which system and when), reviews, and an audit log of sign-ins and changes. Sign-ins
in the audit log include the address and browser or app they came from. Apps that use the optional telemetry
SDK send their usage and crash reports to the same store, which deletes the raw events after the number of
days its admin sets.

The server contacts only what its admin sets up, such as a mail server, a directory (LDAP / Active Directory),
single sign-on, object storage, GitLab, SVN, a code scanner or an AI endpoint. For Kofra Desktop updates it
reads the latest release from GitHub, unless `KOFRA_DESKTOP_UPDATES=false` or `KOFRA_DESKTOP_UPDATE_URL`
points it at an internal copy. That request carries no information about the store's users.

## Contact

Questions about Kofra's software, or about this page, go to [GitHub issues](https://github.com/vineetjk/kofra/issues).
