/** Display names for the built-in app types. */
export const APP_TYPES = {
  generic: { label: "Any file", icon: "▤", hint: "Zips, PDFs, tools that don't fit elsewhere" },
  windows: { label: "Windows", icon: "⊞", hint: "MSI, MSIX and EXE installers" },
  macos: { label: "macOS", icon: "⌘", hint: "DMG and PKG, notarisation checked" },
  linux: { label: "Linux", icon: "◭", hint: "DEB, RPM, AppImage" },
  android: { label: "Android", icon: "◉", hint: "APK and AAB, signer pinned" },
  ios: { label: "iOS", icon: "◐", hint: "IPA for enterprise and ad-hoc" },
  "vscode-extension": { label: "VS Code extensions", icon: "⧉", hint: "VSIX with an Open VSX feed" },
  python: { label: "Python", icon: "◇", hint: "Wheels and sdists, pip-installable" },
  firmware: { label: "Firmware", icon: "⌁", hint: "Images for devices, with OTA" },
  web: { label: "Web apps", icon: "◎", hint: "Links and PWAs" },
  "mcp-server": { label: "MCP servers", icon: "⇄", hint: "Tools for AI assistants" },
  "browser-extension": { label: "Browser extensions", icon: "⬚", hint: "Chrome and Firefox packages" },
};
