<script setup lang="ts">
/*
 * The download page: the latest release for the visitor's system first, then every file of it, then every
 * earlier release. Read from GitHub's public API in the browser, so the page is current without a docs rebuild.
 */
import { withBase } from "vitepress";
import { computed, onMounted, ref } from "vue";

const REPO = "vineetjk/kofra";
const RELEASES = `https://github.com/${REPO}/releases`;
const IMAGE = "ghcr.io/vineetjk/kofra";

interface Asset { name: string; size: number; browser_download_url: string; download_count: number }
interface Release { tag_name: string; name: string | null; html_url: string; published_at: string; prerelease: boolean; draft: boolean; assets: Asset[] }

type Os = "windows" | "mac" | "linux" | "other";
type Arch = "x64" | "arm64";
type Kind = "server" | "desktop" | "vscode" | "mcp" | "checksums" | "other";
interface File { asset: Asset; kind: Kind; os?: Os; arch?: Arch | "both"; label: string; note?: string; order: number }

/** What each file is, from its name. Unknown names still show, under "Other files". */
function describe(a: Asset): File | undefined {
  const n = a.name;
  if (n.endsWith(".blockmap") || /^latest.*\.ya?ml$/.test(n)) return undefined; // the desktop app's updater reads these
  if (n === "SHA256SUMS") return { asset: a, kind: "checksums", label: "Checksums", note: "SHA-256 of every file", order: 90 };
  let m: RegExpExecArray | null;
  if ((m = /^kofra_.+_(amd64|arm64)\.deb$/.exec(n))) return { asset: a, kind: "server", os: "linux", arch: m[1] === "amd64" ? "x64" : "arm64", label: `Ubuntu / Debian (${m[1]})`, note: ".deb, runs as a systemd service", order: m[1] === "amd64" ? 10 : 11 };
  if (/^kofra-.+\.msi$/.test(n)) return { asset: a, kind: "server", os: "windows", arch: "x64", label: "Windows (x64)", note: ".msi, runs as a Windows service", order: 20 };
  if ((m = /^kofra-desktop-.+-win-(x64|arm64)\.exe$/.exec(n))) return { asset: a, kind: "desktop", os: "windows", arch: m[1] as Arch, label: `Windows (${m[1] === "x64" ? "x64" : "ARM64"})`, note: "Windows 10 and 11", order: m[1] === "x64" ? 10 : 11 };
  if (/^kofra-desktop-.+-win\.exe$/.test(n)) return { asset: a, kind: "desktop", os: "windows", arch: "both", label: "Windows (x64 and ARM64)", note: "One installer for both", order: 12 };
  if (/^kofra-desktop-.+-mac-.+\.dmg$/.test(n)) return { asset: a, kind: "desktop", os: "mac", arch: "both", label: "macOS (Apple silicon and Intel)", note: ".dmg", order: 20 };
  if (/^kofra-desktop-.+-mac-.+\.zip$/.test(n)) return { asset: a, kind: "desktop", os: "mac", arch: "both", label: "macOS (zip)", note: "The same app, zipped", order: 22 };
  if ((m = /^kofra-desktop-.+-linux-(amd64|arm64)\.deb$/.exec(n))) return { asset: a, kind: "desktop", os: "linux", arch: m[1] === "amd64" ? "x64" : "arm64", label: `Ubuntu / Debian (${m[1]})`, note: ".deb", order: 30 };
  if ((m = /^kofra-desktop-.+-linux-(x86_64|arm64|aarch64)\.AppImage$/.exec(n))) return { asset: a, kind: "desktop", os: "linux", arch: m[1] === "x86_64" ? "x64" : "arm64", label: `Other Linux (${m[1]})`, note: "AppImage", order: 32 };
  if (/^kofra-mcp-.+\.mjs$/.test(n)) return { asset: a, kind: "mcp", label: "Kofra MCP server", note: "One file, runs on Node.js 22 or later", order: 10 };
  if (n.endsWith(".vsix")) return { asset: a, kind: "vscode", label: "Kofra for VS Code", note: ".vsix, for VS Code, VSCodium and Cursor", order: 10 };
  return { asset: a, kind: "other", label: n, order: 50 };
}

const KINDS: Array<{ kind: Kind; title: string; blurb: string }> = [
  { kind: "server", title: "Kofra server", blurb: "The store itself, for a server or a PC that stays on." },
  { kind: "desktop", title: "Kofra Desktop", blurb: "The store as an app: one-click installs and updates." },
  { kind: "vscode", title: "Kofra for VS Code", blurb: "Browse and install your store's extensions from VS Code." },
  { kind: "mcp", title: "Kofra MCP server", blurb: "Browse the store and publish releases from an AI assistant in your editor." },
  { kind: "checksums", title: "Checksums", blurb: "Check a download with sha256sum -c SHA256SUMS." },
  { kind: "other", title: "Other files", blurb: "" },
];
const OS_NAME: Record<Os, string> = { windows: "Windows", mac: "macOS", linux: "Linux", other: "your system" };

const releases = ref<Release[]>([]);
const state = ref<"loading" | "ready" | "error">("loading");
const os = ref<Os>("other");
const arch = ref<Arch>("x64");
const mobile = ref(false);

const versionOf = (r: Release) => r.tag_name.replace(/^v/, "");
const files = (r: Release) => r.assets.map(describe).filter((f): f is File => !!f).sort((a, b) => a.order - b.order || a.label.localeCompare(b.label));
const latest = computed(() => releases.value.find((r) => !r.prerelease) ?? releases.value[0]);
const older = computed(() => releases.value.filter((r) => r !== latest.value));
const latestFiles = computed(() => (latest.value ? files(latest.value) : []));
const groups = (list: File[]) => KINDS.map((k) => ({ ...k, files: list.filter((f) => f.kind === k.kind) })).filter((g) => g.files.length);

/** The best file of a kind for this visitor: same system, then same processor (or one for both). */
function pick(kind: Kind): File | undefined {
  const mine = latestFiles.value.filter((f) => f.kind === kind && f.os === os.value);
  return mine.find((f) => f.arch === arch.value) ?? mine.find((f) => f.arch === "both") ?? (arch.value === "arm64" ? undefined : mine[0]);
}
const forMe = computed(() => [pick("desktop"), pick("server")].filter((f): f is File => !!f));
const vscode = computed(() => latestFiles.value.find((f) => f.kind === "vscode"));
const mcp = computed(() => latestFiles.value.find((f) => f.kind === "mcp"));
const MCP_SOURCE = `https://github.com/${REPO}/blob/main/integrations/mcp/kofra-mcp.mjs`;
const mcpConfig = computed(() => JSON.stringify({
  mcpServers: {
    kofra: {
      command: "node",
      args: [`/path/to/${mcp.value?.asset.name ?? "kofra-mcp.mjs"}`],
      env: { KOFRA_URL: "https://apps.example.com", KOFRA_TOKEN: "kfr_…" },
    },
  },
}, null, 2));
const BREW = "brew install vineetjk/tap/kofra-desktop";
const dockerPull = computed(() => (latest.value ? `docker pull ${IMAGE}:${versionOf(latest.value)}` : ""));
/** Which copy button last copied, so it can say so for a moment. */
const copied = ref("");
async function copy(key: string, text: string) {
  try { await navigator.clipboard.writeText(text); copied.value = key; setTimeout(() => copied.value === key && (copied.value = ""), 1500); } catch { /* no clipboard: the text is selectable */ }
}

const size = (b: number) => (b >= 1 << 20 ? `${(b / (1 << 20)).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const date = (iso: string) => new Date(iso).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });

async function detect() {
  const nav = navigator as Navigator & { userAgentData?: { platform?: string; mobile?: boolean; getHighEntropyValues?: (h: string[]) => Promise<{ architecture?: string; bitness?: string }> } };
  const ua = navigator.userAgent;
  const platform = (nav.userAgentData?.platform || navigator.platform || ua).toLowerCase();
  mobile.value = nav.userAgentData?.mobile ?? /android|iphone|ipad|ipod/i.test(ua);
  if (/android|iphone|ipad|ipod/i.test(ua)) os.value = "other";
  else if (/win/.test(platform)) os.value = "windows";
  else if (/mac/.test(platform)) os.value = "mac";
  else if (/linux|x11|cros/.test(platform)) os.value = "linux";
  if (/aarch64|arm64|armv8/i.test(ua)) arch.value = "arm64";
  try {
    const h = await nav.userAgentData?.getHighEntropyValues?.(["architecture", "bitness"]);
    if (h?.architecture === "arm") arch.value = "arm64";
  } catch { /* not offered: keep the guess */ }
}

const CACHE = "kofra-docs-releases";
async function load() {
  try {
    const hit = JSON.parse(sessionStorage.getItem(CACHE) ?? "null") as { at: number; data: Release[] } | null;
    if (hit && Date.now() - hit.at < 10 * 60_000) { releases.value = hit.data; state.value = "ready"; return; }
  } catch { /* no storage */ }
  try {
    const res = await fetch(`https://api.github.com/repos/${REPO}/releases?per_page=50`, { headers: { accept: "application/vnd.github+json" } });
    if (!res.ok) throw new Error(String(res.status));
    const data = ((await res.json()) as Release[]).filter((r) => !r.draft && r.assets.length);
    releases.value = data;
    state.value = data.length ? "ready" : "error";
    try { sessionStorage.setItem(CACHE, JSON.stringify({ at: Date.now(), data })); } catch { /* full or off */ }
  } catch {
    state.value = "error";
  }
}

onMounted(() => { detect(); load(); });
</script>

<template>
  <div class="kd">
    <p v-if="state === 'loading'" class="kd-muted">Looking up the latest release…</p>

    <div v-else-if="state === 'error'" class="custom-block warning">
      <p class="custom-block-title">Couldn't load the releases here</p>
      <p>GitHub didn't answer, or limited how often this page may ask. Every release is on the
        <a :href="RELEASES">Releases page</a>.</p>
    </div>

    <template v-else-if="latest">
      <section class="kd-hero">
        <div class="kd-hero-head">
          <span class="kd-version">Kofra {{ versionOf(latest) }}</span>
          <span v-if="latest.prerelease" class="kd-badge kd-pre">Pre-release</span>
          <span class="kd-muted">Released {{ date(latest.published_at) }} · <a :href="latest.html_url">Release notes</a></span>
        </div>

        <template v-if="forMe.length">
          <template v-if="os === 'mac'">
            <p class="kd-for">For macOS, install Kofra Desktop with Homebrew:</p>
            <div class="kd-cmd">
              <code>{{ BREW }}</code>
              <button type="button" class="kd-copy" :class="{ 'kd-copied': copied === 'brew' }" :aria-label="copied === 'brew' ? 'Copied' : 'Copy command'" :title="copied === 'brew' ? 'Copied' : 'Copy'" @click="copy('brew', BREW)">
                <svg v-if="copied === 'brew'" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>
                <svg v-else viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
              </button>
            </div>
            <p class="kd-for">Or download it, then see <a href="#install-on-macos">the first launch steps</a>:</p>
          </template>
          <p v-else class="kd-for">For {{ OS_NAME[os] }} ({{ arch === "arm64" ? "ARM64" : "x64" }}):</p>
          <div class="kd-primary">
            <a v-for="f in forMe" :key="f.asset.name" class="kd-btn" :href="f.asset.browser_download_url">
              <span class="kd-btn-title">{{ f.kind === "desktop" ? "Kofra Desktop" : "Kofra server" }}</span>
              <span class="kd-btn-sub">{{ f.label }} · {{ size(f.asset.size) }}</span>
            </a>
            <a v-if="vscode" class="kd-btn kd-btn-alt" :href="vscode.asset.browser_download_url">
              <span class="kd-btn-title">Kofra for VS Code</span>
              <span class="kd-btn-sub">.vsix · {{ size(vscode.asset.size) }}</span>
            </a>
          </div>
          <p v-if="os === 'mac'" class="kd-muted">The server has no macOS installer: run it with <a :href="withBase('/install/docker')">Docker</a> or <a :href="withBase('/install/source')">from source</a>.</p>
        </template>
        <p v-else-if="mobile" class="kd-for">Kofra runs on a server and your computers. On a phone or tablet, open your store in the browser. All downloads are below.</p>
        <p v-else class="kd-for">Choose your system below.</p>

        <p class="kd-docker">Run the server with Docker:</p>
        <div class="kd-cmd">
          <code>{{ dockerPull }}</code>
          <button type="button" class="kd-copy" :class="{ 'kd-copied': copied === 'docker' }" :aria-label="copied === 'docker' ? 'Copied' : 'Copy command'" :title="copied === 'docker' ? 'Copied' : 'Copy'" @click="copy('docker', dockerPull)">
            <svg v-if="copied === 'docker'" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>
            <svg v-else viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
          </button>
        </div>
      </section>
    </template>

    <section class="kd-mcp" aria-labelledby="mcp-server">
      <div class="kd-mcp-head">
        <img class="kd-mcp-logo kd-light" :src="withBase('/mcp.svg')" alt="" width="56" height="56">
        <img class="kd-mcp-logo kd-dark" :src="withBase('/mcp-dark.svg')" alt="" width="56" height="56">
        <div>
          <h2 id="mcp-server" tabindex="-1">Kofra MCP server</h2>
          <p class="kd-muted">Let an AI assistant in VS Code, Cursor or another MCP client browse your store and publish releases for you, with an API token. One file, runs on Node.js 22 or later.</p>
        </div>
      </div>
      <div class="kd-primary">
        <a v-if="mcp" class="kd-btn" :href="mcp.asset.browser_download_url" download>
          <span class="kd-btn-title">Download the MCP server</span>
          <span class="kd-btn-sub">{{ mcp.asset.name }} · {{ size(mcp.asset.size) }}</span>
        </a>
        <a v-else class="kd-btn" :href="MCP_SOURCE">
          <span class="kd-btn-title">Get the MCP server</span>
          <span class="kd-btn-sub">kofra-mcp.mjs from the repository</span>
        </a>
        <a class="kd-btn kd-btn-alt" :href="withBase('/publish/mcp')">
          <span class="kd-btn-title">Set it up</span>
          <span class="kd-btn-sub">VS Code, Cursor and other clients</span>
        </a>
      </div>
      <div class="kd-mcp-config">
        <div class="kd-mcp-config-head"><span>Add to your client's MCP settings</span><button type="button" @click="copy('mcp', mcpConfig)">{{ copied === "mcp" ? "Copied" : "Copy" }}</button></div>
        <pre><code>{{ mcpConfig }}</code></pre>
      </div>
    </section>

    <template v-if="state === 'ready' && latest">

      <h2 id="all-files" tabindex="-1">All files in {{ versionOf(latest) }}</h2>
      <div v-for="g in groups(latestFiles)" :key="g.kind" class="kd-group">
        <h3>{{ g.title }}</h3>
        <p v-if="g.blurb" class="kd-muted">{{ g.blurb }}</p>
        <table>
          <tbody>
            <tr v-for="f in g.files" :key="f.asset.name" :class="{ 'kd-mine': forMe.includes(f) }">
              <td><a :href="f.asset.browser_download_url">{{ f.label }}</a><span v-if="forMe.includes(f)" class="kd-badge">For this computer</span><div v-if="f.note" class="kd-muted kd-small">{{ f.note }}</div></td>
              <td class="kd-name"><code>{{ f.asset.name }}</code></td>
              <td class="kd-size">{{ size(f.asset.size) }}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <h2 id="earlier-releases" tabindex="-1">Earlier releases</h2>
      <p v-if="!older.length" class="kd-muted">None yet.</p>
      <details v-for="r in older" :key="r.tag_name" class="kd-release">
        <summary>
          <span class="kd-release-name">Kofra {{ versionOf(r) }}</span>
          <span v-if="r.prerelease" class="kd-badge kd-pre">Pre-release</span>
          <span class="kd-muted">{{ date(r.published_at) }}</span>
        </summary>
        <p><a :href="r.html_url">Release notes</a></p>
        <table>
          <tbody>
            <tr v-for="f in files(r)" :key="f.asset.name">
              <td><a :href="f.asset.browser_download_url">{{ f.kind === "other" ? f.asset.name : `${KINDS.find((k) => k.kind === f.kind)!.title}: ${f.label}` }}</a></td>
              <td class="kd-size">{{ size(f.asset.size) }}</td>
            </tr>
          </tbody>
        </table>
      </details>
      <p class="kd-muted">Everything is also on the <a :href="RELEASES">GitHub Releases page</a>.</p>
    </template>
  </div>
</template>

<style scoped>
.kd-muted { color: var(--vp-c-text-2); }
.kd-small { font-size: 13px; }
.kd-hero { margin: 24px 0 8px; padding: 24px; border: 1px solid var(--vp-c-divider); border-radius: 12px; background: var(--vp-c-bg-soft); }
.kd-hero-head { display: flex; flex-wrap: wrap; align-items: baseline; gap: 8px 12px; }
.kd-version { font-size: 24px; font-weight: 600; }
.kd-for { margin: 16px 0 8px; }
.kd-primary { display: flex; flex-wrap: wrap; gap: 12px; }
.kd-btn { display: grid; gap: 2px; padding: 12px 18px; border-radius: 10px; background: var(--vp-c-brand-3); color: var(--vp-c-white) !important; text-decoration: none !important; min-width: 220px; }
.kd-btn:hover { background: var(--vp-c-brand-2); }
.kd-btn-alt { background: var(--vp-c-default-soft); color: var(--vp-c-text-1) !important; }
.kd-btn-alt:hover { background: var(--vp-c-default-2); }
.kd-btn-title { font-weight: 600; }
.kd-btn-sub { font-size: 13px; opacity: .85; }
.kd-docker { margin: 20px 0 8px; }
.kd-cmd { display: flex; align-items: center; gap: 8px; max-width: 560px; padding: 6px 6px 6px 16px; border: 1px solid var(--vp-c-divider); border-radius: 10px; background: var(--vp-code-block-bg); }
.kd-cmd code { flex: 1; min-width: 0; overflow-x: auto; white-space: nowrap; padding: 4px 0; background: none; font-size: 14px; color: var(--vp-c-text-1); }
.kd-cmd code::before { content: "$ "; color: var(--vp-c-text-3); user-select: none; }
.kd-copy { flex: none; display: grid; place-items: center; width: 34px; height: 34px; border: 1px solid var(--vp-c-divider); border-radius: 8px; background: var(--vp-c-bg); color: var(--vp-c-text-2); cursor: pointer; transition: color .15s, border-color .15s; }
.kd-copy:hover { color: var(--vp-c-text-1); border-color: var(--vp-c-brand-1); }
.kd-copy svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.kd-copied, .kd-copied:hover { color: var(--vp-c-green-1); border-color: var(--vp-c-green-1); }
.kd-mcp { margin: 24px 0 8px; padding: 24px; border: 1px solid var(--vp-c-divider); border-radius: 12px; }
.kd-mcp-head { display: flex; gap: 16px; align-items: flex-start; margin-bottom: 16px; }
.kd-mcp-head h2 { margin: 0 0 4px; padding: 0; border: 0; font-size: 20px; }
.kd-mcp-head p { margin: 0; }
.kd-mcp-logo { flex: none; }
.kd-mcp-config { margin-top: 16px; border-radius: 10px; background: var(--vp-code-block-bg); overflow: hidden; }
.kd-mcp-config-head { display: flex; justify-content: space-between; align-items: center; padding: 8px 16px; font-size: 13px; color: var(--vp-c-text-2); border-bottom: 1px solid var(--vp-c-divider); }
.kd-mcp-config-head button { font-size: 13px; color: var(--vp-c-brand-1); }
.kd-mcp-config pre { margin: 0; padding: 12px 16px; overflow-x: auto; font-size: 13px; line-height: 1.6; }
.kd-badge { display: inline-block; margin-left: 8px; padding: 0 8px; border-radius: 999px; font-size: 12px; line-height: 20px; background: var(--vp-c-brand-soft); color: var(--vp-c-brand-1); vertical-align: middle; }
.kd-pre { background: var(--vp-c-warning-soft); color: var(--vp-c-warning-1); }
.kd-group table, .kd-release table { display: table; width: 100%; margin: 8px 0 16px; }
.kd-mine td { background: var(--vp-c-brand-soft); }
.kd-name code { font-size: 12px; }
.kd-size { white-space: nowrap; text-align: right; color: var(--vp-c-text-2); }
.kd-release { margin: 8px 0; padding: 8px 16px; border: 1px solid var(--vp-c-divider); border-radius: 8px; }
.kd-release summary { cursor: pointer; display: flex; flex-wrap: wrap; gap: 8px 12px; align-items: baseline; }
.kd-release-name { font-weight: 600; }
@media (max-width: 640px) { .kd-name { display: none; } }
</style>
