# Installing a VS Code extension (.vsix)

A `.vsix` file is a VS Code extension. When a store app is a `.vsix`, you add it to VS Code from the downloaded file. You don't need a terminal.

::: tip Using Kofra Desktop?
[Kofra Desktop](/use/desktop) installs `.vsix` files into VS Code for you. These steps are for the web store.
:::

## Steps

### 1. Open the Extensions view

Click the Extensions icon in the activity bar, or press `Ctrl+Shift+X` (`⇧⌘X` on a Mac).

![VS Code with the Extensions icon and the three-dots menu circled](/images/vscode-extensions.png)

### 2. Choose Install from VSIX…

Click the **…** button at the top of the Extensions panel and pick **Install from VSIX…**.

Prefer the keyboard? Press `F1` (or `Ctrl+Shift+P`, `⇧⌘P` on a Mac), type **Install from VSIX** and press Enter.

![The command palette showing Extensions: Install from VSIX](/images/vscode-palette.png)

### 3. Pick the downloaded file

A file window opens. Choose the `.vsix` you downloaded, usually in your **Downloads** folder, and click **Install**.

### 4. Check it's installed

VS Code shows a message when it's done. If it asks, click **Reload**. The extension is now in your installed list.

![The installed extensions list showing the new extension](/images/vscode-installed.png)

## Use the terminal instead

On an app page, choose **Copy install command** and paste it into a terminal:

```sh
code --install-extension ~/Downloads/your-file.vsix
```

On Windows PowerShell the path is `"$HOME\Downloads\your-file.vsix"`. If `code` isn't found, open VS Code, press `F1` and run **Shell Command: Install 'code' command in PATH**.

## Good to know

- The same steps work in VS Code Insiders, VSCodium and Cursor.
- Installing a newer `.vsix` of the same extension updates it and keeps your settings.
- To remove it, right-click the extension in the Extensions view and choose **Uninstall**.
- The store also shows this guide inside the app at `/guides/vscode`, so people on an internal network can read it without reaching the docs site.

*The screenshots use a sample extension and VS Code's dark theme.*

On the standard VS Code, the [Kofra for VS Code](/use/vscode-extension) extension lists the store's extensions and installs and updates them for you. Using VSCodium or another open-source build? You can also [use the store as the editor's extension gallery](/use/vscode-registry) and skip downloading files by hand.
