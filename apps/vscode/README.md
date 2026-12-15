# Kofra for VS Code

Browse, install and update the extensions in your organisation's [Kofra](https://github.com/vineetjk/kofra) store, from inside VS Code.

![The Kofra view listing a store's extensions](https://raw.githubusercontent.com/vineetjk/kofra/main/docs/images/vscode-ext-list-dark.png)

You need a Kofra store of your own (it is self-hosted and free) to use this. The extension does nothing until you connect it to one.

1. Open the **Kofra** view in the activity bar and choose **Connect to a store**.
2. Enter the store's address, for example `https://apps.example.com` or `https://example.com/store`. The extension shows the store's name and how you can sign in.
3. Sign in the way you do on the store's website:
   - **Username and password**, which covers the store's own accounts and LDAP / Active Directory, or
   - **In your browser**, for single sign-on (Okta, Entra ID, Keycloak and so on). The store opens in your browser with a short code. Check it matches and choose **Approve**.

   If the store is open to everyone, you can also continue without signing in.

There is no token to create or paste. The store gives the extension a read-only token for your account. It shows up in the store under Account → API tokens as "VS Code on <your computer>", and **Sign out** deletes it. If you prefer, you can still paste a read-only API token instead.

The view shows a card for each extension, with its icon, description, rating and installs. **Install** or **Update** from the card, or select it to open a page with the README, changelog, every version (install an older one if you need to) and installation details. VS Code does the rest. When a newer version is published, you get a notification and can **Update all**.

Only extensions your VS Code version can run are offered for install. The store applies its own rules: private extensions only appear for people who may use them.

Settings: `kofra.serverUrl`, `kofra.checkForUpdatesEveryHours`.

## Privacy and security

- The extension talks only to the store address you enter. It sends nothing anywhere else and collects no telemetry.
- Your password goes only to the store and is never saved. The extension keeps just the read-only token the store gives it, in VS Code's secret storage. That token can list and download, nothing more, and expires after 180 days. **Sign out** deletes it on the store.
- Installing hands the downloaded `.vsix` to VS Code's own installer. Only install from a store you trust, as with any extension source.
- READMEs from the store are shown with scripts and remote images disabled.

## Support

Report problems at https://github.com/vineetjk/kofra/issues.
