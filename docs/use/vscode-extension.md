# Kofra for VS Code

**Kofra for VS Code** is an extension that adds your store to the VS Code sidebar. Instead of downloading
`.vsix` files by hand, people open the **Kofra** view, see the extensions the store holds, and install or update
them with a click. It works in the standard Microsoft build of VS Code, with no changes to the editor.

## Get it

Kofra for VS Code is on the **[Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=kofra.kofra)**.

<VscodeInstall />

Or install it like any other extension:

- In VS Code, open the **Extensions** view, search for **Kofra** (published by `kofra`), and choose **Install**, or
- open the [Marketplace page](https://marketplace.visualstudio.com/items?itemName=kofra.kofra) and choose **Install**, or
- from a terminal: `code --install-extension kofra.kofra`.

VS Code keeps it up to date from the Marketplace.

**Computers without access to the Marketplace, and VSCodium.** Download `kofra-vscode-<version>.vsix` from the
[releases page](https://github.com/vineetjk/kofra/releases) and install it with **Extensions → ⋯ → Install from VSIX…**
(or `code --install-extension kofra-vscode-<version>.vsix`). See
[Installing a VS Code extension](/use/vscode-extensions) if you haven't done that before. It isn't on Open VSX, the
registry VSCodium uses, yet.

Tip: upload that same `.vsix` to your own store as a VS Code extension. Then people on machines that can't reach the
Marketplace can update it from the store like any other extension.

## Connect to your store

1. Open the **Kofra** icon in the activity bar and choose **Connect to a store**.
2. Enter the store's address, for example `https://apps.example.com` (or `https://example.com/store` if the store
   is served under a path). The extension reads the store's name and which sign-in methods it offers.

   ![Entering the store's address](/images/vscode-signin-address.png)
3. Pick how to sign in, the same way you sign in on the website:
   - **Username and password**: the store's own accounts, and LDAP / Active Directory when the store uses it.
   - **In your browser**: for single sign-on (or any other method). The store opens at `/connect` with a short code,
     already copied to your clipboard. Sign in there if you haven't, check the code matches what VS Code shows, and choose
     **Approve**. VS Code finishes on its own a few seconds later.
   - **Continue without signing in**, if the store is open to everyone.
   - **Use an API token instead**, if you'd rather paste one.

   ![Choosing how to sign in to the store](/images/vscode-signin-choose.png)

   With a username and password, VS Code asks for each in turn. The password is masked and only sent to the store.

   ![The password prompt](/images/vscode-signin-password.png)

   In the browser, the store asks you to confirm the code before VS Code gets access:

   ![The store's approval page, showing the code to compare](/images/vscode-signin-approve.png)

Nobody has to create or paste a token. When you sign in, the store makes a **read-only** API token for you,
named "VS Code on *your computer*". The extension keeps it in VS Code's secret storage and never saves your
password. The token can list and download what you can see, nothing more. It lasts 180 days, and when it
expires the view asks you to sign in again. You can see it, and revoke it, in the store under
**Account → API tokens**. **Sign out** in the view deletes it as well.

The top of the view shows the store's logo and name and who is signed in.

![Signed in: the store's name, who is signed in, and its extensions](/images/vscode-signin-done.png)

If the token expires or is revoked in the store, the view says so and offers **Sign in**:

![The view after a sign-in has expired](/images/vscode-signin-expired.png)

::: warning Only approve codes you started
The approval page asks you to compare the code with the one VS Code shows. Never approve a code that someone sent you:
approving gives *their* copy of VS Code read access to the store as you.
:::

## Install and update

The sidebar shows one card per extension: its icon (or a coloured tile with initials when it has none), name, version, publisher, rating, install count, a two-line description, and a button that reads **Install** or **Update**, an **Installed** check mark, or a "Needs …" label with the VS Code version it needs when your editor is too old. When updates are waiting, a card above the list offers **Update all**. Type in the search box to filter by name, description or keyword.

![The Kofra sidebar in VS Code's dark theme, listing five extensions](/images/vscode-ext-list-dark.png)

Select a card to open the extension's own page in an editor tab:

- A header with the large icon, name, version, publisher, installs, rating and the last update date, and the buttons **Install**, **Update**, **Uninstall** and **Open in the store**.
- **Details**: the extension's README, shown safely (no scripts, and images are replaced by their description).
- **Changelog** and **Versions**: every version with its date and the VS Code it needs, and **Install this version** to go back to an older one.
- An **Installation** panel with the extension identifier (with a **Copy** button), the latest and installed versions, the VS Code version it needs next to yours, its dependencies, categories and tags.

![An extension's page, with README, versions and installation details](/images/vscode-ext-detail-dark.png)

The look follows your VS Code theme, light or dark. The **Install**, **Update** and **Update all** buttons use your store's brand colour, the one an admin sets under [Appearance](/admin/settings#appearance) in the store's settings, lightened in dark themes so it stays readable. High contrast themes keep VS Code's own colours. A change to the store's colour shows the next time you connect or choose **Refresh**.

![The same page in a light theme](/images/vscode-ext-detail-light.png)

Before you connect, the view explains what it does and offers one button.

![The Kofra view before connecting to a store](/images/vscode-ext-disconnected-dark.png)

- **Update all** appears when newer versions exist. A notification also tells you when a newer version is published. The check runs
  when VS Code starts and every 6 hours (`kofra.checkForUpdatesEveryHours`; `0` checks only at start).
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

## Publishing it to the marketplaces (maintainers)

The release workflow builds `kofra-vscode-<version>.vsix` and attaches it to the GitHub release. A final job can also publish it:

The Visual Studio Marketplace uses trusted publishing: a policy on the `kofra` publisher trusts this repository's `release.yml`, and the job swaps its GitHub OIDC token for a short-lived credential, so there is no token to store or rotate. Open VSX, which VSCodium and other open builds use, takes a secret:

| Secret | Publishes to |
| --- | --- |
| `OVSX_PAT` | Open VSX (skipped with a notice when it isn't set) |
A tag such as `v1.2.0-rc.1` is packaged as 1.2.0 and published as a pre-release. Both marketplaces need the publisher to exist first, and the Visual Studio Marketplace reviews new extensions, so try a pre-release before the first stable version.

::: info About the screenshots
They show the extension's real screens, rendered with the real page code and the colours of VS Code's Dark Modern and Light Modern themes, using sample extensions from a demo store. They are not captures of a VS Code window.
:::
