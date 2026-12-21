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

## Install on macOS {#install-on-macos}

<a id="first-launch-on-macos"></a>

**With Homebrew.** From Kofra's own tap; Homebrew asks once whether you trust it. The cask clears the quarantine
flag after installing, so the first launch isn't blocked, and `brew upgrade` keeps it current:

```bash
brew install vineetjk/tap/kofra-desktop
```

**Or in one line.** This script downloads the latest `.dmg`, checks it against the release's `SHA256SUMS`, copies
the app to Applications and clears the quarantine flag, saying what it does as it goes:

```bash
curl -fsSL https://vineetjk.github.io/kofra/install-macos.sh | sh
```

[Read the script](https://github.com/vineetjk/kofra/blob/main/docs/public/install-macos.sh) before you run it.

**Or from the disk image.** Open the `.dmg` and drag **Kofra Desktop** to **Applications**. The Mac app isn't
notarized by Apple yet, so the first time you open it macOS says it can't check it for malware. To open it:

1. Open Kofra Desktop once, and choose **Done** on the warning.
2. Open **System Settings → Privacy & Security** and scroll down to **Security**.
3. Next to the line about Kofra Desktop, choose **Open Anyway**, then confirm with your password or Touch ID.

Or, in Terminal, after copying it to Applications:

```bash
xattr -dr com.apple.quarantine "/Applications/Kofra Desktop.app"
```

## Code signing policy

Windows installers are signed through the SignPath Foundation's open-source program, starting with
the first release after it approves Kofra. Free code signing provided by [SignPath.io](https://about.signpath.io),
certificate by [SignPath Foundation](https://signpath.org). See the [code signing policy](./code-signing)
for what is signed, who approves each release, and the privacy policy.
