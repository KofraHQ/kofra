# Kofra for VS Code

Browse, install and update the extensions in your organisation's [Kofra](https://github.com/vineetjk/kofra) store, from inside VS Code.

![The Kofra view listing a store's extensions](https://raw.githubusercontent.com/vineetjk/kofra/main/docs/images/vscode-ext-list-dark.png)

You need a Kofra store of your own (it is self-hosted and free) to use this. The extension does nothing until you connect it to one.

1. Open the **Kofra** view in the activity bar and choose **Connect to a store**.
2. Enter the store's address, for example `https://apps.example.com`.
3. If the store asks people to sign in, paste a **read-only API token** (in the store: Account → API tokens). It is kept in VS Code's secret storage, not in settings.

The view shows a card for each extension, with its icon, description, rating and installs. **Install** or **Update** from the card, or select it to open a page with the README, changelog, every version (install an older one if you need to) and installation details. VS Code does the rest. When a newer version is published, you get a notification and can **Update all**.

Only extensions your VS Code version can run are offered for install. The store applies its own rules: private extensions only appear for people who may use them.

Settings: `kofra.serverUrl`, `kofra.checkForUpdatesEveryHours`.

## Privacy and security

- The extension talks only to the store address you enter. It sends nothing anywhere else and collects no telemetry.
- The token is kept in VS Code's secret storage. Use a **read-only** token; that is all this extension needs.
- Installing hands the downloaded `.vsix` to VS Code's own installer. Only install from a store you trust, as with any extension source.
- READMEs from the store are shown with scripts and remote images disabled.

## Support

Report problems at https://github.com/vineetjk/kofra/issues.
