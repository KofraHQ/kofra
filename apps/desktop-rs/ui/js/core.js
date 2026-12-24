// Shared pieces of the Kofra Desktop window: calls into Rust, app state, formatting and the
// building blocks every page uses (icons, cards, buttons, toasts, dialogs). No build step.

const T = window.__TAURI__;
export const invoke = (cmd, args) => T.core.invoke(cmd, args);
export const listen = (event, fn) => T.event.listen(event, (e) => fn(e.payload));

export const state = {
  boot: null,
  store: null,
  apps: null,          // the last full catalogue, for Home, Categories and suggestions
  installed: new Map(),
  updates: new Map(),
  progress: new Map(), // slug → { stage, progress }
  selfUpdate: null,    // a new version of Kofra Desktop itself
};

/* ---------------- formatting ---------------- */

export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
export const icon = (name, cls = "") => `<svg class="icon ${cls}" aria-hidden="true"><use href="icons.svg#i-${name}"/></svg>`;
export const compact = (n) => new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(n ?? 0);
export const bytes = (n) => {
  if (!n) return "";
  const u = ["B", "KB", "MB", "GB"];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(n < 10 && i ? 1 : 0)} ${u[i]}`;
};
export const date = (iso) => (iso ? new Date(iso).toLocaleDateString("en", { year: "numeric", month: "short", day: "numeric" }) : "");
export function timeAgo(iso) {
  if (!iso) return "";
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return "just now";
  const units = [["minute", 60], ["hour", 3600], ["day", 86400], ["week", 604800], ["month", 2629800], ["year", 31557600]];
  let [unit, size] = units[0];
  for (const u of units) if (s >= u[1]) [unit, size] = u;
  return new Intl.RelativeTimeFormat("en", { numeric: "auto" }).format(-Math.floor(s / size), unit);
}
export const plural = (n, one, many = `${one}s`) => `${compact(n)} ${n === 1 ? one : many}`;

/* ---------------- app types, platforms and colours (as on the web store) ---------------- */

export const TONES = [
  ["#F59E0B", "#EA580C"], ["#8B5CF6", "#6366F1"], ["#0EA5E9", "#2563EB"], ["#10B981", "#0D9488"],
  ["#F43F5E", "#DB2777"], ["#64748B", "#1E293B"], ["#84CC16", "#16A34A"], ["#D946EF", "#9333EA"],
];
export function toneOf(key) {
  let h = 0;
  for (const c of String(key ?? "")) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h % TONES.length;
}
export const gradient = (tone, angle = 135) => `linear-gradient(${angle}deg, ${TONES[tone % 8][0]}, ${TONES[tone % 8][1]})`;

/*
 * Platform logos, in the text colour like the other icons. Apple asks others not to use its logo: set
 * APPLE_LOGO to false to show macOS and iOS with a plain laptop or tablet icon instead.
 */
export const APPLE_LOGO = true;
const OS_ICON = {
  windows: "brand-windows", macos: APPLE_LOGO ? "brand-apple" : "laptop", linux: "brand-linux", android: "brand-android",
  ios: APPLE_LOGO ? "brand-apple" : "tablet-smartphone", firmware: "cpu", web: "globe", any: "box",
};
export const osIcon = (os) => OS_ICON[os] ?? "box";

export const APP_TYPES = {
  generic: { label: "File", plural: "Files", icon: "file-archive" },
  windows: { label: "Windows", plural: "Windows apps", icon: OS_ICON.windows },
  macos: { label: "macOS", plural: "macOS apps", icon: OS_ICON.macos },
  linux: { label: "Linux", plural: "Linux apps", icon: OS_ICON.linux },
  android: { label: "Android", plural: "Android apps", icon: OS_ICON.android },
  ios: { label: "iOS", plural: "iOS apps", icon: OS_ICON.ios },
  "vscode-extension": { label: "VS Code", plural: "VS Code extensions", icon: "code-xml" },
  python: { label: "Python", plural: "Python packages", icon: "brand-python" },
  firmware: { label: "Firmware", plural: "Firmware", icon: "cpu" },
  web: { label: "Web app", plural: "Web apps", icon: "globe" },
  "mcp-server": { label: "MCP server", plural: "MCP servers", icon: "plug" },
  "browser-extension": { label: "Extension", plural: "Browser extensions", icon: "puzzle" },
};
export const typeOf = (id) => APP_TYPES[id] ?? { label: id, plural: id, icon: "box" };
const OS = { windows: "Windows", macos: "macOS", linux: "Linux", android: "Android", ios: "iOS", firmware: "Firmware", web: "Web", any: "All platforms" };
const ARCH = { x64: "x64", arm64: "ARM64", x86: "32-bit", armv7: "ARMv7", universal: "Universal", any: "" };
export const osLabel = (os) => OS[os] ?? os;
export const platformLabel = (f) => [osLabel(f.os), ARCH[f.arch] ?? f.arch].filter(Boolean).join(" · ");
export const thisComputer = () => osLabel(state.boot?.os ?? "any");

/* ---------------- images ---------------- */

const seen = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    seen.unobserve(e.target);
    loadMedia(e.target);
  }
}, { rootMargin: "300px" });

async function loadMedia(el) {
  const path = el.dataset.media;
  if (!path) return;
  try {
    const src = await invoke("media", { path });
    const img = new Image();
    img.alt = "";
    img.decoding = "async";
    img.src = src;
    await img.decode().catch(() => {});
    el.appendChild(img);
    el.classList.add("has-img");
  } catch {
    /* keep the drawn placeholder */
  }
}

/** Starts loading every [data-media] image inside `root` as it scrolls into view. */
export function hydrate(root = document) {
  root.querySelectorAll("[data-media]:not([data-seen])").forEach((el) => {
    el.dataset.seen = "1";
    seen.observe(el);
  });
}

/** An app icon: the store's image when it has one, drawn in the app's colours until it loads. */
/* An app without its own icon gets a logo drawn from its name and summary, the same way the
   store's website does it: a symbol that matches what it does, or else its initials. */
const LOGO_WORDS = [
  [/\b(firmware|flash\w*|boards?|gateways?|embedded|chips?|mcu|ota|devices?)\b/i, "cpu"],
  [/\b(mcp|plugins?|connectors?|integrations?|webhooks?)\b/i, "plug"],
  [/\b(modbus|serial|usb|protocols?|frames?|packets?|network\w*|routes?|traffic)\b/i, "route"],
  [/\b(extensions?|add-?ons?)\b/i, "puzzle"],
  [/\b(tickets?|chat|messag\w*|support|comments?)\b/i, "message-square"],
  [/\b(release notes|changelogs?|documents?|docs|reports?|pdf)\b/i, "file"],
  [/\b(analytics|metrics?|dashboards?|insights?|stats|charts?)\b/i, "chart-column"],
  [/\b(monitor\w*|performance|latency|speed|benchmarks?)\b/i, "gauge"],
  [/\b(security|secure|compliance|audit\w*|vulnerab\w*)\b/i, "shield-check"],
  [/\b(licen[cs]es?|keys?|secrets?|passwords?|credentials?)\b/i, "key-round"],
  [/\b(git|repos?|repositor\w*|branch\w*|merge|pipelines?|builds?)\b/i, "git-branch"],
  [/\b(tests?|testing|qa|inspections?|checklists?|validat\w*)\b/i, "clipboard-check"],
  [/\b(sync\w*|backups?|updat\w*|migrat\w*)\b/i, "refresh-cw"],
  [/\b(alerts?|notif\w*|pager|on-?call)\b/i, "bell"],
  [/\b(e?mail|newsletters?)\b/i, "mail"],
  [/\b(labels?|badges?|identity)\b/i, "id-card"],
  [/\b(design\w*|themes?|colou?rs?|palettes?)\b/i, "palette"],
  [/\b(images?|photos?|cameras?|screenshots?|scans?|scanner)\b/i, "image"],
  [/\b(schedul\w*|shifts?|timesheets?|clock)\b/i, "clock"],
  [/\b(teams?|people|staff|directory|onboarding)\b/i, "users"],
  [/\b(cli|shell|terminal|commands?|scripts?)\b/i, "terminal"],
  [/\b(code|debug\w*|decod\w*|sdk|apis?|parsers?|lint\w*|compil\w*)\b/i, "code-xml"],
  [/\b(mobile|field|phones?|tablets?)\b/i, "smartphone"],
  [/\b(web|browser|portal|website)\b/i, "globe"],
  [/\b(packages?|install\w*|deploy\w*)\b/i, "package"],
];

function logoMark(app) {
  for (const text of [app.name, app.summary]) {
    if (!text) continue;
    for (const [re, glyph] of LOGO_WORDS) if (re.test(text)) return icon(glyph);
  }
  const words = String(app.name ?? "").replace(/[^\p{L}\p{N} ]+/gu, " ").split(/\s+/).filter(Boolean);
  const letters = (words.length > 1 ? words[0][0] + words[1][0] : (words[0] ?? "?").slice(0, 1)).toUpperCase();
  return `<span class="initials">${esc(letters)}</span>`;
}

export function appIcon(app, cls = "") {
  const media = app.iconUrl ? ` data-media="${esc(app.iconUrl)}"` : "";
  // While a real icon loads, show the app's type; without one, its generated logo.
  const mark = app.iconUrl ? icon(typeOf(app.type).icon) : logoMark(app);
  return `<span class="appicon ${cls}" style="background:${gradient(toneOf(app.slug))}"${media}>${mark}</span>`;
}

export function avatar(name) {
  const initials = String(name ?? "?").split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("") || "?";
  return `<span class="avatar" style="background:${gradient(toneOf(name), 160)}">${esc(initials)}</span>`;
}

export function stars(value, cls = "") {
  let out = "";
  for (let i = 1; i <= 5; i++) out += icon("star", value >= i - 0.25 ? "on" : "off");
  return `<span class="stars ${cls}" aria-label="${value.toFixed(1)} out of 5">${out}</span>`;
}

export const ratingTag = (app) =>
  app.ratingCount > 0
    ? `<span class="rating">${app.rating.toFixed(1)} ${icon("star")}</span>`
    : `<span class="rating none">No ratings yet</span>`;

/* ---------------- install state and buttons ---------------- */

/** What the Get button says for an app right now. */
export function actionOf(app) {
  const p = state.progress.get(app.slug);
  if (p) return { kind: "busy", label: p.stage === "install" ? "Installing" : `${Math.round(p.progress * 100)}%`, p: p.stage === "install" ? 1 : p.progress };
  if (state.updates.has(app.slug)) return { kind: "update", label: "Update" };
  // Installed apps open from here when Kofra Desktop knows where they went; otherwise they just say so.
  if (state.installed.has(app.slug)) return state.installed.get(app.slug)?.place?.open ? { kind: "open", label: "Open" } : { kind: "done", label: "Installed" };
  if (!app.match) return { kind: "view", label: "View" };
  return { kind: "get", label: "Get" };
}

/*
 * Each action has its own look, so a glance tells them apart: Get and Update are filled in the brand colour,
 * Open is outlined (the app is installed), and View is plain text with an arrow (it only opens the app's page).
 */
const GET_CLASS = { busy: "busy", update: "update", done: "done", open: "open", view: "view", get: "" };
const getLabel = (a) => (a.kind === "view" ? `${a.label}${icon("chevron-right")}` : a.kind === "open" ? `${icon("check")}${a.label}` : esc(a.label));

export function getButton(app) {
  const a = actionOf(app);
  return `<button class="get ${GET_CLASS[a.kind]}" data-get="${esc(app.slug)}" data-name="${esc(app.name)}" style="--p:${a.p ?? 0}" title="${a.kind === "view" ? "No build for this computer. Open to see all downloads" : a.kind === "open" ? "Installed. Open it" : ""}"><span class="bar"></span><span class="label">${getLabel(a)}</span></button>`;
}

/** Opens an installed app. */
export async function openApp(slug, name) {
  try { await invoke("open_app", { slug }); } catch (e) { toast("err", `Couldn't open ${name ?? "the app"}`, String(e)); }
}

/** The platforms an app runs on, as small logos, for cards. */
export function platformIcons(platforms = []) {
  const shown = platforms.filter((p) => ["windows", "macos", "linux", "android", "ios"].includes(p));
  return shown.length ? `<div class="card-plat">${shown.map((p) => `<span title="${esc(osLabel(p))}">${icon(osIcon(p))}</span>`).join("")}</div>` : "";
}

/** Refreshes every Get button for an app, wherever it is on the page. */
export function refreshButtons(slug) {
  const app = findApp(slug);
  document.querySelectorAll(`[data-get="${CSS.escape(slug)}"]`).forEach((b) => {
    const a = actionOf(app ?? { slug, match: true });
    b.className = `get ${GET_CLASS[a.kind]}`;
    b.style.setProperty("--p", a.p ?? 0);
    b.querySelector(".label").innerHTML = getLabel(a);
  });
  document.querySelectorAll(`[data-install="${CSS.escape(slug)}"]`).forEach((b) => b.dispatchEvent(new CustomEvent("refresh")));
}

export const findApp = (slug) => state.apps?.find((a) => a.slug === slug);

const RESULT_TEXT = {
  installed: (v) => `Version ${v} is installed.`,
  "installed-restart": (v) => `Version ${v} is installed. Restart your computer to finish.`,
  opened: () => "Opened with your system's installer. Finish there.",
  saved: () => "Saved to your downloads folder.",
};

/** Installs an app (or another build of it), with progress on every button that shows it. */
export async function installApp(slug, name, fileId) {
  if (state.progress.has(slug)) return;
  state.progress.set(slug, { stage: "download", progress: 0 });
  refreshButtons(slug);
  try {
    const r = await invoke("install", { slug, fileId: fileId ?? null });
    state.installed.set(slug, r.installed);
    state.updates.delete(slug);
    const samples = state.boot.mode === "samples";
    toast("ok", `${name} ${samples ? "added to your library" : r.result === "opened" || r.result === "saved" ? "downloaded" : "installed"}`,
      samples ? "This is a sample app, so nothing was run on your computer." : (RESULT_TEXT[r.result] ?? RESULT_TEXT.installed)(r.installed.version));
  } catch (e) {
    toast("err", `Couldn't install ${name}`, String(e));
  } finally {
    state.progress.delete(slug);
    refreshButtons(slug);
    updateBadge();
  }
}

export function updateBadge() {
  const b = document.getElementById("updates-badge");
  const n = state.updates.size;
  b.hidden = n === 0;
  b.textContent = n;
}

export async function loadInstalled() {
  const list = await invoke("installed");
  state.installed = new Map(list.map((i) => [i.slug, i]));
}

/* ---------------- feedback ---------------- */

export function toast(kind, title, text = "") {
  const el = document.createElement("div");
  el.className = `toast ${kind}`;
  // The icon is the app's own drawing; the words are set as plain text, so a message can never become markup.
  el.innerHTML = icon(kind === "ok" ? "circle-check" : kind === "err" ? "circle-x" : "info");
  const body = el.appendChild(document.createElement("div"));
  body.appendChild(document.createElement("b")).textContent = title;
  if (text) body.appendChild(document.createElement("small")).textContent = text;
  document.getElementById("toasts").appendChild(el);
  setTimeout(() => { el.classList.add("out"); setTimeout(() => el.remove(), 300); }, kind === "err" ? 7000 : 4500);
}

/** Opens a dialog; returns a function that closes it. */
export function modal(html, { wide = false, onClose } = {}) {
  const root = document.getElementById("modal-root");
  const scrim = document.createElement("div");
  scrim.className = "scrim";
  scrim.innerHTML = `<div class="dialog ${wide ? "wide" : ""}" role="dialog" aria-modal="true">${html}</div>`;
  const close = () => {
    scrim.remove();
    document.removeEventListener("keydown", onKey);
    onClose?.();
  };
  const onKey = (e) => { if (e.key === "Escape") close(); };
  scrim.addEventListener("mousedown", (e) => { if (e.target === scrim) close(); });
  document.addEventListener("keydown", onKey);
  root.appendChild(scrim);
  scrim.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", close));
  hydrate(scrim);
  setTimeout(() => scrim.querySelector("input, button.primary")?.focus(), 30);
  return { el: scrim.firstElementChild, close };
}

export function problem(err, retry = true) {
  const text = String(err);
  const signIn = /sign in/i.test(text);
  return `<div class="problem">
    <div class="art">${icon(signIn ? "lock" : "wifi-off", "lg")}</div>
    <h3>${signIn ? "Sign in to see this store" : "Something went wrong"}</h3>
    <p>${esc(text)}</p>
    ${signIn ? `<button class="btn primary" data-action="sign-in">${icon("log-in")} Sign in</button>` : retry ? `<button class="btn" data-action="retry">${icon("refresh-cw")} Try again</button>` : ""}
  </div>`;
}

export const skeletonCards = (n = 6) => `<div class="grid">${Array.from({ length: n }, () => `<div class="skel card"></div>`).join("")}</div>`;

/** Loads the catalogue once per visit; pages filter it themselves. */
export async function catalogue(force = false) {
  if (!state.apps || force) {
    const list = await invoke("list_apps", { q: null, kind: null });
    state.apps = list.items;
  }
  return state.apps;
}

/** Applies the store's brand colour (falls back to Kofra amber). */
export function applyTheme(theme) {
  const c = theme?.colors ?? {};
  const ok = (v) => typeof v === "string" && /^#[0-9a-f]{6}$/i.test(v);
  document.documentElement.style.setProperty("--accent", ok(c.primary) ? c.primary : "#B45309");
  document.documentElement.style.setProperty("--accent-2", ok(c.accent) ? c.accent : "#0E7490");
}

export function applyAppearance(mode) {
  const dark = mode === "dark" || (mode !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
}
