---
title: MCP server
description: Browse your Kofra store and publish releases from an AI assistant in your editor, with the Kofra MCP server.
---

![](/mcp.svg){.kofra-mcp-logo .light-only width=88 height=88} ![](/mcp-dark.svg){.kofra-mcp-logo .dark-only width=88 height=88}

# MCP server

The Kofra MCP server lets an AI assistant in your editor look up apps in your store and publish new
releases from files on your computer, as you. Ask it something like *"Publish dist/fleet-tool-2.1.0.msi as
version 2.1.0 of fleet-tool, with the changelog as the notes"*, and it uploads the release the same way
[CI](./ci) does.

It works with any client that speaks the [Model Context Protocol](https://modelcontextprotocol.io), including
VS Code's agent mode and Cursor. It runs on your computer, talks to your store's [REST API](/reference/api) with
an [API token](./tokens), and is one file with no packages to install.

## What it can do

| Tool | What it does | Changes anything |
| --- | --- | --- |
| `kofra_store_info` | The store's name and the app types it accepts. Checks the connection | No |
| `kofra_search_apps` | Find apps by name, summary or publisher, or list the apps you publish (`mine`) | No |
| `kofra_get_app` | One app's listing and releases, with each release's state and files | No |
| `kofra_create_app` | Create a new app listing that you own | Yes |
| `kofra_publish_release` | Upload a version from files on your computer, with notes, a channel and an optional source code zip | Yes |
| `kofra_release_status` | Where a release stands: scan, approval steps, decisions and the reviewer's note | No |

Everything goes through the store's own rules. A release still waits for its [code scan](/admin/code-scanning)
and [approval flow](/admin/review) if the store has them, and the store records it as published through MCP.
The server can't approve releases, change settings or manage people: tokens never act as an admin.

## Before you start

1. **Node.js 22 or later** on the computer that runs your editor. Check with `node --version`.
2. **The server file.** Download `kofra-mcp-<version>.mjs` from the [Download page](/download#mcp-server) and keep
   it somewhere stable, such as `~/.kofra/kofra-mcp.mjs`. It's also in the repository at
   [`integrations/mcp/kofra-mcp.mjs`](https://github.com/vineetjk/kofra/blob/main/integrations/mcp/kofra-mcp.mjs).
3. **An API token.** In your store, open **Account → API tokens** and create one named after where it's used (for
   example *MCP: work laptop*). Choose **Publish and read** to publish, or **Read only** if the assistant should
   only look things up.

## Add it to your editor

### VS Code

Add this to `.vscode/mcp.json` in your project, or run **MCP: Open User Configuration** for every project. VS Code
asks for the token the first time the server starts and keeps it in its encrypted secret storage, so it isn't in
the file.

```json
{
  "inputs": [
    { "type": "promptString", "id": "kofra-token", "description": "Kofra API token (kfr_…)", "password": true }
  ],
  "servers": {
    "kofra": {
      "type": "stdio",
      "command": "node",
      "args": ["/Users/you/.kofra/kofra-mcp.mjs"],
      "env": {
        "KOFRA_URL": "https://apps.example.com",
        "KOFRA_TOKEN": "${input:kofra-token}",
        "KOFRA_WORKDIR": "${workspaceFolder}"
      }
    }
  }
}
```

Then open the chat in **Agent** mode and turn on the Kofra tools.

### Cursor and other MCP clients

Most clients read the same `mcpServers` block. In Cursor it goes in `~/.cursor/mcp.json`, or in `.cursor/mcp.json`
for one project:

```json
{
  "mcpServers": {
    "kofra": {
      "command": "node",
      "args": ["/Users/you/.kofra/kofra-mcp.mjs"],
      "env": {
        "KOFRA_URL": "https://apps.example.com",
        "KOFRA_TOKEN": "kfr_…"
      }
    }
  }
}
```

On Windows, write the path as `"C:\\Users\\you\\.kofra\\kofra-mcp.mjs"`. Clients that start a command from a
terminal can also take it as one line:

```sh
KOFRA_URL=https://apps.example.com KOFRA_TOKEN=kfr_… node ~/.kofra/kofra-mcp.mjs
```

## Settings

| Variable | Needed | What it is |
| --- | --- | --- |
| `KOFRA_URL` | Yes | Your store's address, such as `https://apps.example.com`. Include the path if the store is served under one (`https://tools.example.com/store`) |
| `KOFRA_TOKEN` | Yes | An [API token](./tokens), `kfr_…` |
| `KOFRA_WORKDIR` | No | Where relative file paths start. Defaults to the folder the client starts the server in |

If a setting is missing, the tools say which one instead of failing silently, so the assistant can tell you.

## Keeping it safe

- **Use one token per computer** and revoke it on the **Account** page if the computer is lost. A **Read only**
  token is enough for looking things up.
- **Keep the token out of shared files.** In VS Code, use the `inputs` prompt above. Elsewhere, keep the config file
  out of the repository, or set `KOFRA_TOKEN` in your environment instead of the file.
- **Use `https://`.** The server warns if the store's address is `http://` and not on your own computer, because the
  token would cross the network unencrypted.
- **Check before you publish.** Published versions can't be replaced, so most clients ask before running a tool
  that changes something. Read the version and file list before you allow it.
- The server uploads only the files named in a request, and only regular files.

## Troubleshooting

| Message | What to do |
| --- | --- |
| *Set KOFRA_URL…* or *KOFRA_TOKEN isn't set* | Add the variable to the server's `env` block and restart it from your client |
| *The store said 401* | The token is wrong, expired or revoked. Create a new one |
| *The store said 403* | The token is read-only, or you don't manage that app |
| *The store said 409* | That version already exists. Use a new version number |
| *Couldn't reach the store* | Check the address, the VPN, or a proxy. Open the address in a browser from the same computer |
| No tools show up | Run `node --version` (22 or later) and check the path to the file. Most clients show the server's log, which starts with `[kofra-mcp]` |
