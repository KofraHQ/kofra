# Kofra for VS Code

**Kofra for VS Code** is an extension that adds your store to the VS Code sidebar. Instead of downloading
`.vsix` files by hand, people open the **Kofra** view, see the extensions the store holds, and install or update
them with a click. It works in the standard Microsoft build of VS Code, with no changes to the editor.

## Get it

Download `kofra-vscode-<version>.vsix` from the [releases page](https://github.com/vineetjk/kofra/releases) and
install it once, using **Extensions → ⋯ → Install from VSIX…** (or `code --install-extension kofra-vscode-<version>.vsix`).
See [Installing a VS Code extension](/use/vscode-extensions) if you haven't done that before.

Tip: upload that same file to your own store as a VS Code extension. After that, anyone who has the
extension can update it from the store like any other.

## Connect to your store

1. Open the **Kofra** icon in the activity bar and choose **Connect to a store**.
2. Enter the store's address, for example `https://apps.example.com`.
3. If the store asks people to sign in, paste a **read-only API token**. Make one in the store under
   **Account → API tokens** (members get read-only tokens automatically). Leave it empty if the store is open.

The token is kept in VS Code's secret storage, not in your settings file. The extension checks the address and token
before saving them, and says in plain words if something is wrong.

## Install and update

- The view lists every extension the store holds that you may use, with its version and whether it's installed.
- Select the download icon to install. The extension downloads the file and hands it to VS Code's own installer.
- Use the search icon to filter by name, description or keyword.
- When a newer version is published, VS Code shows a notification and **Update all** installs them. The check runs when VS Code starts
  and every 6 hours (`kofra.checkForUpdatesEveryHours`; `0` checks only at start).
- Extensions that need a newer VS Code than yours are shown but not offered for install.

The store's rules apply as usual: private extensions only show up for people who may use them, and installing counts against the person.

## Settings

| Setting | Meaning |
| --- | --- |
| `kofra.serverUrl` | The store's address. **Connect to a store** sets it for you |
| `kofra.checkForUpdatesEveryHours` | How often to look for updates. 6 by default |

## How it differs from the extension gallery

The [extension gallery](/use/vscode-registry) replaces the editor's marketplace, which only VSCodium and similar builds
allow. This extension needs no such support, so it's the option for the standard VS Code. It talks to the same
endpoints on the store.

It installs extensions you pick from the store. It doesn't show up inside the Extensions view's own search box. Extensions
it installs update through this extension, not through VS Code's built-in update button.
