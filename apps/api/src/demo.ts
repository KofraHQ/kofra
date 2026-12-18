import { Readable } from "node:stream";
import type { Ctx } from "./http.js";
import { detectArch, detectOs } from "./detect.js";
import { hashPassword, newToken } from "./passwords.js";

interface DemoApp {
  slug: string;
  name: string;
  type: string;
  category: string;
  summary: string;
  description: string;
  publisher: number;
  releases: Array<{ version: string; daysAgo: number; channel?: string; notes: string; files: string[] }>;
  downloads: number;
}

const PUBLISHERS = [
  { email: "production.eng@demo.kofra", name: "Production Engineering" },
  { email: "firmware.tools@demo.kofra", name: "Firmware Tools" },
  { email: "devex@demo.kofra", name: "Developer Experience" },
  { email: "iot.platform@demo.kofra", name: "IoT Platform" },
  { email: "service.apps@demo.kofra", name: "Service Apps" },
];
const MEMBERS = ["Asha Rao", "Daniel Kim", "Meera Iyer", "Tom Becker", "Lina Haddad", "Ravi Menon", "Sofia Marin", "Ken Ito"];

const APPS: DemoApp[] = [
  {
    slug: "fleet-flasher", name: "Fleet Flasher", type: "windows", category: "Production", publisher: 0, downloads: 420,
    summary: "Flash firmware to many boards over USB at once, with per-port logs.",
    description: "Fleet Flasher programs up to 32 boards in parallel from one PC.\n\nEach USB port gets its own log, progress bar and pass/fail result, and the run report can be exported as CSV for the line supervisor.\n\nSupports STM32 (DFU and SWD via ST-LINK), ESP32 (serial bootloader) and TI C2000 (UART boot).",
    releases: [
      { version: "4.1.0", daysAgo: 40, notes: "Parallel ESP32 flashing.", files: ["fleet-flasher-4.1.0-x64.msi", "fleet-flasher_4.1.0_amd64.deb"] },
      { version: "4.2.0", daysAgo: 1, notes: "Per-port logs can be exported as CSV.\nFixed a hang when a hub is unplugged mid-flash.", files: ["fleet-flasher-4.2.0-x64.msi", "fleet-flasher-4.2.0-arm64.msi", "fleet-flasher_4.2.0_amd64.deb", "fleet-flasher_4.2.0_arm64.deb"] },
    ],
  },
  {
    slug: "modbus-lens", name: "Modbus Lens", type: "vscode-extension", category: "Developer tools", publisher: 1, downloads: 260,
    summary: "Decode Modbus RTU and TCP frames inline while you debug.",
    description: "Highlights Modbus frames in serial and TCP captures, decodes function codes and register maps, and flags CRC errors.\n\nRegister maps are read from a simple YAML file in your workspace.",
    releases: [{ version: "0.9.4", daysAgo: 3, notes: "Register maps can now include scaling and units.", files: ["modbus-lens-0.9.4.vsix"] }],
  },
  {
    slug: "release-notes-mcp", name: "Release Notes MCP", type: "mcp-server", category: "AI", publisher: 2, downloads: 45,
    summary: "Lets AI assistants search release notes and changelogs across products.",
    description: "An MCP server that indexes release notes from this store and your Git repositories, so assistants can answer \"what changed in 4.2?\" with links.",
    releases: [{ version: "0.3.0", daysAgo: 5, channel: "beta", notes: "First beta.", files: ["release-notes-mcp-0.3.0-x64.msi", "release-notes-mcp_0.3.0_amd64.deb"] }],
  },
  {
    slug: "gateway-firmware", name: "Gateway Firmware", type: "firmware", category: "Firmware", publisher: 3, downloads: 380,
    summary: "Cellular gateway image with OTA delta packages.",
    description: "Production image for the cellular IoT gateway. Includes the bootloader, application image and an OTA delta from the previous release.",
    releases: [{ version: "3.1.7", daysAgo: 2, notes: "Modem watchdog recovers after network loss within 60 s.", files: ["gateway-firmware-3.1.7.bin", "gateway-firmware-3.1.6-to-3.1.7.delta.bin"] }],
  },
  {
    slug: "field-companion", name: "Field Companion", type: "android", category: "Service", publisher: 4, downloads: 210,
    summary: "Commission drives on site over Bluetooth and upload the report.",
    description: "Guided commissioning for field engineers: connect over Bluetooth, read parameters, run the checklist and upload a signed report.",
    releases: [{ version: "2.3.0", daysAgo: 6, notes: "Offline mode for sites without coverage.", files: ["field-companion-2.3.0.apk"] }],
  },
  {
    slug: "rack-log-viewer", name: "Rack Log Viewer", type: "linux", category: "Testing", publisher: 1, downloads: 90,
    summary: "Tail and filter device logs from the test rack.",
    description: "Connects to every board on the test rack over serial-over-IP and merges their logs into one filterable view.",
    releases: [{ version: "1.8.2", daysAgo: 9, notes: "Regex filters are remembered per rack.", files: ["rack-log-viewer_1.8.2_amd64.deb", "rack-log-viewer-1.8.2-x86_64.AppImage"] }],
  },
  {
    slug: "ticket-peek", name: "Ticket Peek", type: "browser-extension", category: "Developer tools", publisher: 2, downloads: 140,
    summary: "See a ticket's status and owner by hovering over its number on any page.",
    description: "Hover over a ticket number in email, chat or a pull request to see its status, owner and last update without leaving the page.\n\nWorks in Chrome and Edge.",
    releases: [{ version: "1.4.0", daysAgo: 4, notes: "Shows the ticket's due date in the hover card.", files: ["ticket-peek-1.4.0.crx", "ticket-peek-1.4.0.zip"] }],
  },
  {
    slug: "label-studio", name: "Label Studio", type: "windows", category: "Operations", publisher: 0, downloads: 30,
    summary: "Print asset and serial labels from the stores desk.",
    description: "Prints serial-number and asset labels on Zebra and Brother printers from a CSV or a barcode scan.",
    releases: [{ version: "1.2.0", daysAgo: 14, notes: "Brother QL-820NWB support.", files: ["label-studio-1.2.0-x64.msi"] }],
  },
];

const REVIEWS = [
  [5, "Saves us an hour every production run. The per-port log export is exactly what QA asked for."],
  [4, "Works well. Would love a dark theme for the line PCs."],
  [5, ""],
  [3, "Good, but the first run needs admin rights to install the USB driver."],
  [5, "Finally one place to get the right version."],
  [4, ""],
] as const;

/** Fills a fresh store with sample apps, releases, downloads, reviews and likes. */
export async function seedDemo(ctx: Ctx): Promise<boolean> {
  const store = await ctx.store();
  if (!store) return false;
  if (await ctx.db.one("SELECT 1 FROM apps WHERE store_id = $1", [store.id])) return false;
  const pw = await hashPassword(`demo-${newToken()}`);
  const org = await ctx.db.one<{ id: string }>("SELECT id FROM organizations WHERE store_id = $1 LIMIT 1", [store.id]);

  const publisherIds: string[] = [];
  for (const p of PUBLISHERS) {
    const r = await ctx.db.one<{ id: string }>(
      "INSERT INTO users (store_id, email, name, password_hash, role) VALUES ($1, $2, $3, $4, 'publisher') ON CONFLICT (store_id, email) DO UPDATE SET name = EXCLUDED.name RETURNING id",
      [store.id, p.email, p.name, pw],
    );
    publisherIds.push(r!.id);
  }
  const memberIds: string[] = [];
  for (const name of MEMBERS) {
    const r = await ctx.db.one<{ id: string }>(
      "INSERT INTO users (store_id, email, name, password_hash, role) VALUES ($1, $2, $3, $4, 'member') ON CONFLICT (store_id, email) DO UPDATE SET name = EXCLUDED.name RETURNING id",
      [store.id, `${name.toLowerCase().replace(/\s+/g, ".")}@demo.kofra`, name, pw],
    );
    memberIds.push(r!.id);
  }

  const DAY = 86_400_000;
  for (const [i, d] of APPS.entries()) {
    const app = await ctx.db.one<{ id: string }>(
      "INSERT INTO apps (store_id, org_id, slug, type, visibility, category, owner_id) VALUES ($1, $2, $3, $4, 'org', $5, $6) RETURNING id",
      [store.id, org!.id, d.slug, d.type, d.category, publisherIds[d.publisher]],
    );
    await ctx.db.query(
      "INSERT INTO listings (app_id, store_id, locale, title, short_description, description) VALUES ($1, $2, 'en', $3, $4, $5)",
      [app!.id, store.id, d.name, d.summary, d.description],
    );
    const artifactIds: Array<{ id: string; os: string }> = [];
    for (const rel of d.releases) {
      const at = new Date(Date.now() - rel.daysAgo * DAY - i * 3_600_000);
      const r = await ctx.db.one<{ id: string }>(
        `INSERT INTO releases (store_id, app_id, version, channel, state, notes, source, created_by, created_at, published_at)
         VALUES ($1, $2, $3, $4, 'published', $5, 'ci', $6, $7, $7) RETURNING id`,
        [store.id, app!.id, rel.version, rel.channel ?? "stable", rel.notes, publisherIds[d.publisher], at],
      );
      for (const fileName of rel.files) {
        const body = Buffer.from(`Kofra demo file: ${fileName}\nThis is placeholder content, not a real installer.\n`);
        const stored = await ctx.storage.put(Readable.from(body), 1024 * 1024);
        const f = await ctx.db.one<{ id: string }>(
          `INSERT INTO artifacts (store_id, release_id, file_name, size, sha256, os, arch, storage_key, signer_fingerprint, scan_state)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'not-scanned') RETURNING id`,
          [store.id, r!.id, fileName, stored.size, stored.sha256, detectOs(fileName), detectArch(fileName), stored.key,
            d.type === "windows" || d.type === "android" ? "demo-signer" : null],
        );
        artifactIds.push({ id: f!.id, os: detectOs(fileName) });
      }
    }
    // Downloads spread over the last 30 days, weighted towards recent days.
    const recent = artifactIds.slice(-Math.max(1, artifactIds.length / d.releases.length));
    for (let n = 0; n < d.downloads; n++) {
      const f = recent[n % recent.length]!;
      const ago = Math.floor(Math.pow(Math.random(), 1.6) * 30 * DAY);
      await ctx.db.query(
        "INSERT INTO downloads (store_id, app_id, artifact_id, user_id, os, at) VALUES ($1, $2, $3, $4, $5, $6)",
        [store.id, app!.id, f.id, memberIds[n % memberIds.length], f.os === "any" ? "windows" : f.os, new Date(Date.now() - ago)],
      );
    }
    const reviewers = memberIds.slice(i % 3, (i % 3) + 3 + (i % 4));
    for (const [k, uid] of reviewers.entries()) {
      const [rating, body] = REVIEWS[(i + k) % REVIEWS.length]!;
      await ctx.db.query(
        "INSERT INTO reviews (store_id, app_id, user_id, rating, body, version, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7)",
        [store.id, app!.id, uid, rating, body, d.releases.at(-1)!.version, new Date(Date.now() - (k + 1) * DAY)],
      );
      if ((k + i) % 2 === 0) await ctx.db.query("INSERT INTO likes (app_id, user_id, store_id) VALUES ($1, $2, $3)", [app!.id, uid, store.id]);
    }
  }
  return true;
}
