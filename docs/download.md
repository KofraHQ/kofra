---
title: Download
description: The latest Kofra release for your system, and every earlier release.
outline: [2, 2]
---

# Download

The latest release for the computer you're on comes first. Every file is checked by the
`SHA256SUMS` file in its release. Which one do you need?

- **Kofra server** is the store itself. Install it on a server, or a PC that stays on. Then follow
  [First-run setup](./install/setup). It also runs with [Docker](./install/docker).
- **Kofra Desktop** is optional: the store as an app on people's computers. See [Kofra Desktop](./use/desktop).
- **Kofra for VS Code** browses and installs your store's extensions. Get it from the
  [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=kofra.kofra), or as a `.vsix` below for computers that can't reach it. See
  [Kofra for VS Code](./use/vscode-extension).

  <VscodeInstall />

- **Kofra MCP server** lets an AI assistant in your editor browse the store and publish releases for you. See
  [MCP server](./publish/mcp).

<Downloads />

## Code signing policy

Windows installers are signed through the SignPath Foundation's open-source program, starting with
the first release after it approves Kofra. Free code signing provided by [SignPath.io](https://about.signpath.io),
certificate by [SignPath Foundation](https://signpath.org). See the [code signing policy](./code-signing)
for what is signed, who approves each release, and the privacy policy.
