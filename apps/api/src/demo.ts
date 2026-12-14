import type { CatalogueEntry } from "./repository.js";

/** Sample catalogue for `KOFRA_DEMO=1`, so a fresh store can be explored before anything is published. */
export function demoCatalogue(now = Date.now()): CatalogueEntry[] {
  const ago = (hours: number) => new Date(now - hours * 3_600_000).toISOString();
  return [
    { slug: "fleet-flasher", name: "Fleet Flasher", summary: "Flash firmware to many boards over USB at once, with per-port logs.", type: "windows", version: "4.2.0", channel: "stable", publisher: "Production Engineering", updatedAt: ago(3), downloads: 1284, source: "ci", signed: true },
    { slug: "modbus-lens", name: "Modbus Lens", summary: "Decode Modbus RTU and TCP frames inline while you debug.", type: "vscode-extension", version: "0.9.4", channel: "stable", publisher: "Firmware Tools", updatedAt: ago(9), downloads: 642, source: "ci", signed: true },
    { slug: "release-notes-mcp", name: "Release Notes MCP", summary: "Lets AI assistants search release notes and changelogs across products.", type: "mcp-server", version: "0.3.0", channel: "beta", publisher: "Developer Experience", updatedAt: ago(20), downloads: 87, source: "mcp", signed: false },
    { slug: "gateway-firmware", name: "Gateway Firmware", summary: "Cellular gateway image with OTA delta packages.", type: "firmware", version: "3.1.7", channel: "stable", publisher: "IoT Platform", updatedAt: ago(30), downloads: 3410, source: "ci", signed: true },
    { slug: "field-companion", name: "Field Companion", summary: "Commission drives on site over Bluetooth and upload the report.", type: "android", version: "2.3.0", channel: "stable", publisher: "Service Apps", updatedAt: ago(52), downloads: 958, source: "ci", signed: true },
    { slug: "canbus-tools", name: "canbus-tools", summary: "CAN and J1939 decoding helpers for test scripts.", type: "python", version: "0.14.1", channel: "stable", publisher: "Firmware Tools", updatedAt: ago(75), downloads: 2210, source: "cli", signed: true },
    { slug: "rack-log-viewer", name: "Rack Log Viewer", summary: "Tail and filter device logs from the test rack.", type: "linux", version: "1.8.2", channel: "stable", publisher: "Test Automation", updatedAt: ago(130), downloads: 411, source: "web", signed: false },
    { slug: "qa-results", name: "QA Results", summary: "Test station results with pass rates by board and fixture.", type: "web", version: "2026.12.1", channel: "stable", publisher: "Test Automation", updatedAt: ago(170), downloads: 0, source: "web", signed: false },
    { slug: "label-studio", name: "Label Studio", summary: "Print asset and serial labels from the stores desk.", type: "macos", version: "1.2.0", channel: "stable", publisher: "Operations", updatedAt: ago(260), downloads: 64, source: "web", signed: true },
  ];
}
