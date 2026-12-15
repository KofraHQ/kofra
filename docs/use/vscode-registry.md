# Use the store as your editor's extension gallery

VS Code and its open-source builds can search, install and update extensions straight from the store, the
same way they do from a public marketplace. Apps of the **VS Code extension** type, with a `.vsix` file, are
served in the format these editors speak.

This works with editors that let you choose their extension registry: **VSCodium**, **Code - OSS** and other
open-source builds. Microsoft's own VS Code is built to use Microsoft's marketplace, so for that editor use the
[Kofra for VS Code](/use/vscode-extension) extension instead.

## Point your editor at the store

Make a **read-only API token** under **Account → API tokens** if the store needs sign-in, then put it in
the address. If the store lets anyone browse, leave the `t/kfr_…` part out.

For VSCodium, set these before it starts (a launcher script, or your shell profile):

```bash
export VSCODE_GALLERY_SERVICE_URL="https://apps.example.com/vscode/t/kfr_YOUR_TOKEN/gallery"
export VSCODE_GALLERY_ITEM_URL="https://apps.example.com/vscode/t/kfr_YOUR_TOKEN/item"
```

Or edit `product.json` in the editor's install folder (an update may overwrite it):

```json
"extensionsGallery": {
  "serviceUrl": "https://apps.example.com/vscode/t/kfr_YOUR_TOKEN/gallery",
  "itemUrl": "https://apps.example.com/vscode/t/kfr_YOUR_TOKEN/item"
}
```

Restart the editor. The **Extensions** view now shows what the store holds, and offers updates when you publish
a new version.

::: warning The token is in the address
Addresses end up in logs and settings files, so the store only accepts **read-only** tokens there and
refuses one that can publish. Make a separate token for each person or machine, so you can revoke one without
breaking the rest.
:::

## Publish an extension

Upload the `.vsix` as a release of an app with the **VS Code extension** type, like any other app. The store
reads `publisher`, `name`, `version`, the display name, description, categories, keywords, the VS Code version it
needs, its icon and README from the file's own `package.json`.

- The extension is identified as `publisher.name`, for example `acme.modbus-lens`. Several releases of the same
  extension become its versions in the editor.
- The version the editor sees is the one inside `package.json`, not the version you typed in the release form. Keep them the same.
- Private apps stay private: an extension limited to teams, or waiting for access, doesn't show up for people
  who can't use it, and installing counts against the person like any download.

## What to know

- A `.vsix` the store can't read (not a zip, or no `extension/package.json`) is left out and a line is written to the log.
- Files up to 200 MB are read. Extensions built for one platform only are listed as universal.
- Not built yet: the Open VSX REST API and the `ovsx publish` command (publish through the store instead),
  ratings and reviews from inside the editor, and signed extensions.
