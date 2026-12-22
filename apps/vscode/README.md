# Kofra for VS Code

**Your organisation's private extensions, in VS Code's sidebar.** Browse, install and update the extensions in your
company's [Kofra](https://github.com/vineetjk/kofra) store without downloading `.vsix` files or hunting through chat
threads for the latest version.

![Installing Kofra in VS Code, connecting to a store, then installing and updating its extensions](https://raw.githubusercontent.com/vineetjk/kofra/main/docs/images/vscode-ext-demo.gif)

![The Kofra view listing a store's extensions in its brand colour, in VS Code's light and dark themes](https://raw.githubusercontent.com/vineetjk/kofra/main/docs/images/vscode-ext-list-light-dark.png)

> **You need a Kofra store to use this.** Kofra is a free, self-hosted app store that organisations run on their own
> network. If your team already has one, you only need its address. If not, see
> [Kofra on GitHub](https://github.com/vineetjk/kofra) to set one up. The extension does nothing until you connect it.

## Features

- **Every extension your store offers**, as cards with icon, description, rating and install count, with search.
- **Install or update in one click.** VS Code's own installer does the work, as it would for any extension.
- **Update notifications.** When a newer version is published, you're told which extensions have updates and can
  **Update all** at once.
- **A page for each extension**, with its README, changelog, every version (install an older one if a new release
  breaks something), installation details, and **Uninstall**.
- **Your store's colours.** Install and Update buttons use the colour your store is branded with, and its logo
  sits at the top of the view. Everything else follows your VS Code theme, light, dark or high contrast.
- **Only what fits your editor.** Versions that need a newer VS Code than yours aren't offered for install.
- **Sign in the way you already do**: the store's own accounts, LDAP / Active Directory, or single sign-on in your
  browser (Okta, Microsoft Entra ID, Google, Keycloak). No token to create or paste.
- **Private extensions stay private.** The store decides what you see: extensions limited to other teams don't appear.
- **Works with stores under a path**, such as `https://example.com/store`, as well as on their own address.

![An extension's page, with its README, versions and an Update button in the store's colour](https://raw.githubusercontent.com/vineetjk/kofra/main/docs/images/vscode-ext-detail-dark.png)

## Getting started

1. Open the **Kofra** icon in the activity bar and choose **Connect to a store**.
2. Enter your store's address, for example `https://apps.example.com`. The extension reads the store's name and how
   you can sign in.
3. Choose how to sign in:
   - **Username and password**, for the store's own accounts and for LDAP / Active Directory.
   - **In your browser**, for single sign-on. The store opens with a short code, already copied to your clipboard.
     Check it matches the one VS Code shows, and choose **Approve**. VS Code carries on by itself.
   - **Continue without signing in**, if your store is open to everyone.
   - **Use an API token instead**, if you'd rather paste a read-only token from the store.

![Choosing how to sign in](https://raw.githubusercontent.com/vineetjk/kofra/main/docs/images/vscode-signin-choose.png)

That's it: the store's extensions appear in the view. The store's logo, name and who you're signed in as show at the
top.

> **Only approve codes you started.** Approving a code that someone sent you gives *their* copy of VS Code access to
> the store as you.

## Commands

All commands are in the Command Palette under **Kofra**, and the most used ones are buttons at the top of the view.

| Command | What it does |
| --- | --- |
| **Kofra: Connect to a store…** | Sets the store's address and signs in |
| **Kofra: Sign in…** | Signs in again, for example after your sign-in expired |
| **Kofra: Search…** / **Clear search** | Filters the list |
| **Kofra: Refresh** | Reloads the list from the store |
| **Kofra: Update all** | Installs every available update |
| **Kofra: Install** | Installs an extension (also the **Install** button on each card) |
| **Kofra: Open in the store** | Opens the extension's page on the store's website |
| **Kofra: Sign out and disconnect** | Deletes the extension's access on the store and forgets the store |

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `kofra.serverUrl` | (empty) | Your store's address. Use **Connect to a store…** to set it and sign in |
| `kofra.checkForUpdatesEveryHours` | `6` | How often to look for newer versions of extensions installed from the store. `0` checks only when VS Code starts |

Both are user settings: a workspace can't point the extension at a different store.

## Privacy and security

- **Your store only.** The extension talks only to the store address you enter. It sends nothing anywhere else and
  collects no telemetry.
- **No passwords kept.** Your password goes only to your store and is never saved. When you sign in, the store gives
  the extension a **read-only** token, which is kept in VS Code's secret storage.
- **What that token can do.** It can list and download what you're allowed to see, nothing more.
  - It expires after 180 days, and the view then asks you to sign in again.
  - It shows in the store under **Account → API tokens** as "VS Code on *your computer*", where you can revoke it.
  - **Sign out** deletes it on the store.
- **Installing.** The downloaded `.vsix` goes to VS Code's own installer. As with any extension source, only connect to
  a store your organisation runs and trusts.
- **READMEs.** READMEs from the store are shown with scripts and remote images turned off.
- **Untrusted workspaces.** The extension works in untrusted workspaces, because it never reads or runs anything in
  your workspace.

## Good to know

- **Updates come through this extension.** Extensions installed from your store update through this view, not through
  VS Code's built-in update button, and they don't appear in the Extensions view's search box.
- **VSCodium and other open-source builds.** These can use your store as their extension gallery directly, without
  this extension. See
  [Use the store as your editor's extension gallery](https://vineetjk.github.io/kofra/use/vscode-registry).
- **No Marketplace access at work?** Your store's admin can upload this extension's `.vsix` (from
  [Kofra's releases](https://github.com/vineetjk/kofra/releases)) to the store itself. You then install and update it
  from there like any other extension.

## Troubleshooting

| Problem | What to do |
| --- | --- |
| The store can't be reached | Open the same address in a browser on the same computer. If that fails too, the problem is the network or the store, not VS Code |
| The view says your sign-in expired | Choose **Sign in**. Tokens last 180 days, and an admin may have revoked yours |
| An extension you expect isn't listed | It may be limited to other teams, or waiting for approval. Ask your store's admin |
| **Install** isn't offered for a version | That version needs a newer VS Code than yours. Update VS Code, or install an older version from the extension's page |

## Links

- [Kofra for VS Code documentation](https://vineetjk.github.io/kofra/use/vscode-extension)
- [Kofra documentation](https://vineetjk.github.io/kofra/)
- [Report a problem](https://github.com/vineetjk/kofra/issues)
- [Changelog](https://github.com/vineetjk/kofra/blob/main/apps/vscode/CHANGELOG.md)

Kofra is open source under the [MIT licence](https://github.com/vineetjk/kofra/blob/main/LICENSE).
