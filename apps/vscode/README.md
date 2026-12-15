# Kofra for VS Code

Browse, install and update the extensions in your organisation's [Kofra](https://github.com/vineetjk/kofra) store, from inside VS Code.

1. Open the **Kofra** view in the activity bar and choose **Connect to a store**.
2. Enter the store's address, for example `https://apps.example.com`.
3. If the store asks people to sign in, paste a **read-only API token** (in the store: Account → API tokens). It is kept in VS Code's secret storage, not in settings.

The view lists the store's extensions. Select the download icon to install one, and VS Code does the rest. When a newer version is published, you get a notification and can **Update all**.

Only extensions your VS Code version can run are offered for install. The store applies its own rules: private extensions only appear for people who may use them.

Settings: `kofra.serverUrl`, `kofra.checkForUpdatesEveryHours`.
