/** Shared pieces of the Kofra UI. Plain ES modules; no build step. */

export const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export const icon = (name, cls = "") =>
  `<svg class="icon ${cls}" aria-hidden="true"><use href="/assets/icons.svg#i-${name}"></use></svg>`;

/** The Kofra mark: stacked crates with a lid, over a wave. Drawn in currentColor. */
/** Where the store lives under its host ("" or "/store"), and helpers to move between page paths and browser addresses. */
export const BASE = window.__KOFRA_BASE || "";
const hasBase = (p) => !!BASE && (p === BASE || p.startsWith(`${BASE}/`) || p.startsWith(`${BASE}?`) || p.startsWith(`${BASE}#`));
/** A page path ("/browse") as the browser's address ("/store/browse"). */
export const url = (p) => (BASE && p.startsWith("/") && !p.startsWith("//") && !hasBase(p) ? BASE + p : p);
/** The browser's path ("/store/browse") as the page path ("/browse"). */
export const strip = (p) => (hasBase(p) ? p.slice(BASE.length) || "/" : p);
/** The store's address as people type it, such as https://host/store. */
export const storeOrigin = location.origin + BASE;

/** Whether a sidebar link is the page being shown (All apps also covers app pages, matching their breadcrumb). */
export const isCurrentPath = (href, path) =>
  href === "/" || href === "/admin" ? path === href : href === "/browse" ? path === "/browse" || path.startsWith("/apps/") : path === href || path.startsWith(href + "/");

export const crateMark = `<svg class="kofra-mark" viewBox="0 0 120 120" aria-hidden="true"><rect x="22" y="20" width="76" height="14" rx="5" fill="#F59E0B"/><rect x="26" y="38" width="68" height="22" rx="6" fill="currentColor"/><rect x="26" y="64" width="68" height="22" rx="6" fill="currentColor"/><path d="M14 102q11.5-8 23 0t23 0t23 0t23 0" fill="none" stroke="currentColor" stroke-width="7" stroke-linecap="round"/></svg>`;

/** Eight colour pairs used for app icons and banners. */
export const TONES = [
  ["#F59E0B", "#EA580C"], ["#8B5CF6", "#6366F1"], ["#0EA5E9", "#2563EB"], ["#10B981", "#0D9488"],
  ["#F43F5E", "#DB2777"], ["#64748B", "#1E293B"], ["#84CC16", "#16A34A"], ["#D946EF", "#9333EA"],
];
export function toneOf(key) {
  let h = 0;
  for (const c of String(key ?? "")) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  return h % TONES.length;
}
export const gradient = (tone, angle = 135) => `linear-gradient(${angle}deg, ${TONES[tone % TONES.length][0]}, ${TONES[tone % TONES.length][1]})`;

export const APP_TYPES = {
  generic: { label: "File", plural: "Files", icon: "file-archive", tone: 0 },
  windows: { label: "Windows", plural: "Windows apps", icon: "monitor", tone: 2 },
  macos: { label: "macOS", plural: "macOS apps", icon: "laptop", tone: 0 },
  linux: { label: "Linux", plural: "Linux apps", icon: "terminal", tone: 0 },
  android: { label: "Android", plural: "Android apps", icon: "smartphone", tone: 3 },
  ios: { label: "iOS", plural: "iOS apps", icon: "tablet-smartphone", tone: 0 },
  "vscode-extension": { label: "VS Code", plural: "VS Code extensions", icon: "code-xml", tone: 2 },
  python: { label: "Python", plural: "Python packages", icon: "file-code", tone: 1 },
  firmware: { label: "Firmware", plural: "Firmware", icon: "cpu", tone: 1 },
  web: { label: "Web app", plural: "Web apps", icon: "globe", tone: 3 },
  "mcp-server": { label: "MCP server", plural: "MCP servers", icon: "plug", tone: 4 },
  "browser-extension": { label: "Extension", plural: "Browser extensions", icon: "puzzle", tone: 5 },
};
export const typeOf = (id) => APP_TYPES[id] ?? { label: id, plural: id, icon: "box", tone: 0 };

export const OS = {
  windows: { label: "Windows", icon: "monitor" },
  macos: { label: "macOS", icon: "laptop" },
  linux: { label: "Linux", icon: "terminal" },
  android: { label: "Android", icon: "smartphone" },
  ios: { label: "iOS", icon: "tablet-smartphone" },
  firmware: { label: "Firmware", icon: "cpu" },
  web: { label: "Web", icon: "globe" },
  any: { label: "All platforms", icon: "box" },
};
export const osLabel = (os) => (OS[os] ?? OS.any).label;
export const ARCH = { x64: "x64", arm64: "ARM64", x86: "32-bit", armv7: "ARMv7", universal: "Universal", any: "" };
export const platformLabel = (f) => [osLabel(f.os), ARCH[f.arch] ?? f.arch].filter(Boolean).join(" · ");

export function timeAgo(iso, now = Date.now()) {
  if (!iso) return "";
  const s = Math.max(0, (now - Date.parse(iso)) / 1000);
  if (s < 60) return "just now";
  const units = [["minute", 60], ["hour", 3600], ["day", 86400], ["week", 604800], ["month", 2629800], ["year", 31557600]];
  let [unit, size] = units[0];
  for (const u of units) if (s >= u[1]) [unit, size] = u;
  return new Intl.RelativeTimeFormat("en", { numeric: "auto" }).format(-Math.floor(s / size), unit);
}
export const date = (iso) => (iso ? new Date(iso).toLocaleDateString("en", { year: "numeric", month: "short", day: "numeric" }) : "");
export const compact = (n) => new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(n ?? 0);
export const bytes = (n) => {
  if (!n) return "0 B";
  const u = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(u.length - 1, Math.floor(Math.log(n) / Math.log(1024)));
  return `${(n / 1024 ** i).toFixed(i ? 1 : 0)} ${u[i]}`;
};
export const initials = (s) => String(s ?? "?").split(/[\s@._-]+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("");

export function stars(value, size = "") {
  let out = `<span class="stars ${size}" aria-label="${(+value).toFixed(1)} out of 5">`;
  for (let i = 1; i <= 5; i++) {
    const fill = Math.max(0, Math.min(1, value - (i - 1)));
    out += `<span class="star" style="--fill:${Math.round(fill * 100)}%">${icon("star")}</span>`;
  }
  return out + "</span>";
}

export function appTile(app, size = "") {
  if (app.iconUrl) return `<span class="app-tile ${size} has-img"><img src="${esc(app.iconUrl)}" alt="" loading="lazy"></span>`;
  return `<span class="app-tile ${size} gen" style="background:${gradient(toneOf(app.slug ?? app.name ?? app.type))}">${logoMark(app)}</span>`;
}

/*
 * Generated logos. An app published without an icon still gets one of its own: a symbol picked
 * from the words in its name (then its summary), or its initials when nothing fits, on a
 * colour that comes from its name. Uploading an icon replaces it.
 */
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

/** The symbol for an app's generated logo, or null when its initials suit it better. */
export function logoGlyph(app) {
  for (const text of [app.name, app.summary]) {
    if (!text) continue;
    for (const [re, glyph] of LOGO_WORDS) if (re.test(text)) return glyph;
  }
  return null;
}

/** What goes on a generated logo: the symbol, or one or two initials. */
export function logoMark(app) {
  const glyph = logoGlyph(app);
  if (glyph) return icon(glyph);
  const words = String(app.name ?? "").replace(/[^\p{L}\p{N} ]+/gu, " ").split(/\s+/).filter(Boolean);
  const letters = (words.length > 1 ? words[0][0] + words[1][0] : (words[0] ?? "?").slice(0, 1)).toUpperCase();
  return `<span class="tile-initials">${esc(letters)}</span>`;
}

/* ---------- Kofra Desktop ---------- */

/** Apple keyboards use ⌘ for shortcuts; everyone else uses Ctrl. */
export const isApple = typeof navigator !== "undefined" && /mac|iphone|ipad|ipod/i.test(navigator.userAgentData?.platform || navigator.platform || navigator.userAgent || "");
/** The search shortcut as it's written on this computer's keyboard. */
export const searchKey = isApple ? "⌘K" : "Ctrl K";

/** Present when the store is opened inside the Kofra Desktop app. */
export const desktop = typeof window !== "undefined" ? window.kofraDesktop ?? null : null;

/** Centered empty state. `text` may contain markup; callers escape user content. */
export function emptyState(ic, title, text, actions = "") {
  return `<div class="empty"><div class="empty-icon">${icon(ic, "icon-lg")}</div><h3>${esc(title)}</h3><p>${text}</p>${actions}</div>`;
}

/* ---------- API ---------- */

export class ApiError extends Error {
  constructor(status, body) {
    super(body?.title ?? `Request failed (${status})`);
    this.status = status;
    this.body = body;
  }
  /** Readable text for validation errors from the server. */
  get detailText() {
    const d = this.body?.detail;
    if (Array.isArray(d)) return d.map((i) => `${(i.path ?? []).join(".") || "value"}: ${i.message}`).join("; ");
    return typeof d === "string" ? d : "";
  }
}

export async function api(path, { method = "GET", body, form } = {}) {
  const init = { method, headers: {} };
  if (form) init.body = form;
  else if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers["content-type"] = "application/json";
  }
  const res = await fetch(path, init);
  const text = await res.text();
  const data = text ? (() => { try { return JSON.parse(text); } catch { return text; } })() : null;
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}

/** Upload with progress, for large release files. */
export function upload(path, form, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", path);
    xhr.upload.onprogress = (e) => e.lengthComputable && onProgress?.(e.loaded / e.total);
    xhr.onload = () => {
      let data = null;
      try { data = JSON.parse(xhr.responseText); } catch { /* not JSON */ }
      xhr.status < 300 ? resolve(data) : reject(new ApiError(xhr.status, data));
    };
    xhr.onerror = () => reject(new ApiError(0, { title: "Network error. Check your connection and try again." }));
    xhr.send(form);
  });
}

export function toast(message, kind = "success") {
  let host = document.getElementById("toasts");
  if (!host) {
    host = document.createElement("div");
    host.id = "toasts";
    host.setAttribute("aria-live", "polite");
    document.body.append(host);
  }
  const el = document.createElement("div");
  el.className = `toast toast-${kind}`;
  el.innerHTML = `${icon(kind === "error" ? "circle-x" : "circle-check")}<span></span>`;
  el.querySelector("span").textContent = message;
  host.append(el);
  setTimeout(() => el.classList.add("out"), 3600);
  setTimeout(() => el.remove(), 4000);
}

/* ---------- shell ---------- */

/* A store logo can be any shape. Wide ones replace the name; square-ish and tall ones sit in a box beside it. */
export const isWideLogo = (logo) => !!logo && logo.width / logo.height >= 1.6;
export function storeLogoHTML(logo, storeName) {
  if (!logo) return `<span class="store-logo">${crateMark}</span>`;
  return isWideLogo(logo)
    ? `<img class="store-logo-wide" src="${esc(logo.url)}" alt="${esc(storeName)}" width="${logo.width}" height="${logo.height}">`
    : `<span class="store-logo has-img"><img src="${esc(logo.url)}" alt="" width="${logo.width}" height="${logo.height}"></span>`;
}

/** Whether the signed-in person holds a responsibility (admins hold every one). */
export const can = (user, permission) => !!user && (user.role === "admin" || !!user.permissions?.includes(permission));

/** Whether a page is open to this person: a base role ("publisher"), a responsibility ("perm:teams.manage") or "approver". */
export function mayOpen(user, need) {
  if (need === "member") return true;
  if (!user) return false;
  if (need === "approver") return user.role === "admin" || !!user.approver;
  if (need.startsWith("perm:")) return can(user, need.slice(5));
  if (need.startsWith("publisher|")) return user.role !== "member" || can(user, need.slice(10));
  return ({ member: 0, publisher: 1, admin: 2 })[user.role] >= ({ member: 0, publisher: 1, admin: 2 })[need];
}

export function sidebarHTML({ storeName, logo = null, path = "/", user, counts = {} }) {
  const role = user?.role ?? "member";
  const link = (href, label, ic, count) => {
    const current = isCurrentPath(href, path);
    return `<a href="${href}" data-link ${current ? 'aria-current="page"' : ""}>${icon(ic)}<span>${label}</span>${count ? `<span class="count">${count}</span>` : ""}</a>`;
  };
  const publishing = role !== "member"
    ? `<nav class="nav-group nav" aria-label="Publishing"><div class="nav-title">Publishing</div>
        ${link("/my-apps", "My apps", "package")}
        ${link("/publish", "Publish an app", "upload")}
        ${can(user, "access.review") ? "" : link("/admin/access-requests", "Access requests", "lock", counts.access)}
      </nav>` : "";
  const developer = role === "member"
    ? `<nav class="nav-group nav" aria-label="Publishing"><div class="nav-title">Publishing</div>
        ${link("/developer-access", "Become a publisher", "user-check")}
      </nav>` : "";
  // Admins see everything; people with a custom role see the pages their responsibilities open.
  const isAdmin = role === "admin";
  const adminLinks = [
    isAdmin && link("/admin", "Overview", "chart-column"),
    (isAdmin || user?.approver) && link("/admin/review", "Approvals", "clipboard-check", counts.review),
    can(user, "developers.review") && link("/admin/developers", "Developer requests", "user-check", counts.developers),
    can(user, "access.review") && link("/admin/access-requests", "Access requests", "lock", counts.access),
    can(user, "teams.manage") && link("/admin/teams", "Teams", "layers"),
    can(user, "people.manage") && link("/admin/users", "People", "users"),
    isAdmin && link("/admin/roles", "Roles", "id-card"),
    isAdmin && link("/admin/flows", "Approval flows", "route"),
    can(user, "announcements.manage") && link("/admin/announcements", "Announcements", "bell"),
    isAdmin && link("/admin/settings", "Settings", "settings"),
    isAdmin && link("/admin/server", "Server", "box"),
  ].filter(Boolean);
  const admin = adminLinks.length
    ? `<nav class="nav-group nav" aria-label="${isAdmin ? "Admin" : "Responsibilities"}"><div class="nav-title">${isAdmin ? "Admin" : "Responsibilities"}</div>
        ${adminLinks.join("")}
      </nav>` : "";
  return `
    <a class="store-switch" href="/" data-link aria-label="${esc(storeName)} home">
      ${storeLogoHTML(logo, storeName)}
      ${isWideLogo(logo) ? "" : `<span style="min-width:0"><span class="name">${esc(storeName)}</span><span class="sub">App store</span></span>`}
    </a>
    <div class="sidebar-nav">
    <nav class="nav-group nav" aria-label="Browse">${link("/", "Discover", "compass")}${link("/browse", "All apps", "layout-grid")}${desktop ? link("/installed", "Installed", "package", counts.updates) : ""}</nav>
    ${publishing}
    ${developer}
    ${admin}
    </div>
    <div class="sidebar-foot">
      ${desktop ? "" : `<a class="desktop-link" href="/desktop" data-link>${icon("monitor")}<span><b>Kofra Desktop</b><span>Install apps in one click</span></span></a>`}
      ${user ? `<a class="user" href="/account" data-link><span class="avatar">${esc(initials(user.name || user.email))}</span>
        <span class="who"><b>${esc(user.name || user.email.split("@")[0])}</b><span>${esc(user.email)}</span></span></a>` : ""}
    </div>`;
}

/* ---------- light / dark switch ---------- */

/** The theme in use right now: the person's own choice, else the store default, else the OS. */
export function effectiveTheme() {
  const root = document.documentElement;
  if (root.dataset.theme) return root.dataset.theme;
  const scheme = getComputedStyle(root).colorScheme || "";
  if (scheme.includes("dark") && scheme.includes("light")) return matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  return scheme.includes("dark") ? "dark" : "light";
}
export function themeToggleHTML(cls = "") {
  const dark = effectiveTheme() === "dark";
  return `<button class="btn btn-ghost btn-icon btn-sm theme-toggle ${cls}" type="button" data-theme-toggle aria-label="${dark ? "Switch to light theme" : "Switch to dark theme"}" title="${dark ? "Light theme" : "Dark theme"}">${icon(dark ? "sun" : "moon")}</button>`;
}
document.addEventListener("click", (e) => {
  if (!e.target.closest?.("[data-theme-toggle]")) return;
  const next = effectiveTheme() === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem("kofra-theme", next); } catch {}
  document.querySelectorAll("[data-theme-toggle]").forEach((b) => b.outerHTML = themeToggleHTML(b.classList.contains("theme-corner") ? "theme-corner" : ""));
});

export function topbarHTML(crumbs, { showPublish = true, showTheme = true } = {}) {
  const items = (Array.isArray(crumbs) ? crumbs : [[crumbs]]).map(([label, href], i, all) =>
    i === all.length - 1 ? `<span aria-current="page">${esc(label)}</span>` : `<a href="${href}" data-link>${esc(label)}</a>${icon("chevron-right")}`).join("");
  return `
    <button class="btn btn-ghost btn-icon btn-sm menu-btn" type="button" aria-label="Open navigation" data-action="nav">${icon("list")}</button>
    <div class="crumbs">${items}</div>
    <button class="search-trigger" type="button" data-action="search">${icon("search", "icon-sm")}<span>Search apps…</span><kbd>${searchKey}</kbd></button>
    ${showTheme ? themeToggleHTML() : ""}
    ${showPublish ? `<a class="btn btn-primary btn-sm" href="/publish" data-link>${icon("upload")}<span>Publish</span></a>` : ""}`;
}

/* ---------- catalogue rows ---------- */

export function getButton(a, cls = "btn-secondary btn-sm") {
  if (a.match && desktop) {
    return `<button class="btn ${cls}" type="button" data-install="${esc(a.slug)}" title="${esc(a.match.fileName)}">${icon("download")}<span>Install</span></button>`;
  }
  if (a.match) {
    return `<a class="btn ${cls}" href="${esc(a.match.url)}" download data-download title="${esc(a.match.fileName)}">${icon("download")}<span>Get</span></a>`;
  }
  if (a.locked) return `<a class="btn ${cls}" href="/apps/${esc(a.slug)}" data-link title="Ask for access">${icon("lock")}<span>Request access</span></a>`;
  return `<a class="btn ${cls}" href="/apps/${esc(a.slug)}" data-link title="No build for this device">View</a>`;
}

export function appRowHTML(a, now = Date.now()) {
  const t = typeOf(a.type);
  const platforms = (a.platforms ?? []).map((p) => `<span title="${esc(osLabel(p))}">${icon((OS[p] ?? OS.any).icon, "icon-sm")}</span>`).join("");
  return `<tr data-href="/apps/${esc(a.slug)}">
    <td><a class="cell-app" href="/apps/${esc(a.slug)}" data-link>${appTile(a, "sm")}<div style="min-width:0"><b>${esc(a.name)}</b><span>${esc(a.summary)}</span></div></a></td>
    <td class="col-type"><span class="badge">${icon(t.icon)}${esc(t.label)}</span></td>
    <td class="col-version"><span class="version"><span class="ver">${esc(a.version ?? "–")}</span>${a.channel && a.channel !== "stable" ? `<span class="badge">${esc(a.channel)}</span>` : ""}</span></td>
    <td class="col-platforms"><span class="platforms">${platforms}</span></td>
    <td class="col-rating">${a.ratingCount ? `<span class="rating-inline">${icon("star", "icon-sm")}${(+a.rating).toFixed(1)}</span>` : `<span class="text-muted">–</span>`}</td>
    <td class="col-updated text-muted">${esc(timeAgo(a.updatedAt, now))}</td>
    <td class="right col-downloads text-muted num">${a.downloads ? compact(a.downloads) : "–"}</td>
    <td class="right">${getButton(a)}</td>
  </tr>`;
}

export const TABLE_HEAD = `<thead><tr>
  <th>App</th><th class="col-type">Type</th><th class="col-version">Version</th><th class="col-platforms">Platforms</th><th class="col-rating">Rating</th>
  <th class="col-updated">Updated</th><th class="right col-downloads">Installs</th><th class="right"><span class="sr-only">Actions</span></th>
</tr></thead>`;

/* ---------- cards and banners ---------- */

export function appCard(a) {
  return `<article class="app-card">
    <a class="app-card-link" href="/apps/${esc(a.slug)}" data-link>
      ${appTile(a, "lg")}
      <div class="app-card-text"><b>${esc(a.name)}</b><span>${esc(a.publisher ?? typeOf(a.type).label)}</span></div>
    </a>
    <p>${esc(a.summary)}</p>
    <div class="app-card-foot">
      ${a.ratingCount ? `<span class="rating-inline">${icon("star", "icon-sm")}${(+a.rating).toFixed(1)}</span>` : `<span class="badge">${esc(typeOf(a.type).label)}</span>`}
      <span class="text-muted">${a.downloads ? `${compact(a.downloads)} installs` : esc(timeAgo(a.updatedAt))}</span>
      ${getButton(a)}
    </div>
  </article>`;
}

/**
 * A banner Kofra designs from an app, so nobody has to make artwork app by app. kind is
 * "featured" (an admin promoted it), "popular" (most installed this month) or "new" (launched in
 * the last 30 days). The colours come from the app, the art from its icon or generated logo.
 */
export function banner(a, index, kind = a.promotedAt ? "featured" : "popular") {
  const tone = (a.promotedAt ? a.promoTone ?? 0 : toneOf(a.slug)) % TONES.length;
  const type = typeOf(a.type);
  const days = a.firstPublishedAt ? Math.max(0, Math.floor((Date.now() - Date.parse(a.firstPublishedAt)) / 86_400_000)) : null;
  const kicker = kind === "featured" ? [icon("star", "icon-sm"), "Featured"]
    : kind === "new" ? [icon("sparkles", "icon-sm"), days === null ? "New" : days === 0 ? "New today" : `New · ${days === 1 ? "yesterday" : `${days} days ago`}`]
    : [icon("chart-column", "icon-sm"), "Popular this month"];
  const chips = [
    `${icon(type.icon, "icon-sm")}${esc(type.label)}`,
    a.ratingCount ? `${icon("star", "icon-sm")}${a.rating.toFixed(1)}` : a.version ? `v${esc(a.version)}` : "",
    a.downloads30d ? `${icon("download", "icon-sm")}${a.downloads30d.toLocaleString()} this month` : a.publisher ? esc(a.publisher) : "",
  ].filter(Boolean);
  return `<article class="banner banner-${kind}" style="--b1:${TONES[tone][0]};--b2:${TONES[tone][1]}" data-index="${index}" aria-roledescription="slide" aria-label="${esc(a.name)}">
    <div class="banner-copy">
      <span class="banner-kicker">${kicker[0]}<span>${kicker[1]}</span></span>
      <h2>${esc(a.promoHeadline || a.name)}</h2>
      <p>${esc(a.promoHeadline ? `${a.name}: ${a.summary}` : a.summary)}</p>
      <div class="banner-actions">
        ${a.match ? (desktop
          ? `<button class="btn btn-light" type="button" data-install="${esc(a.slug)}">${icon("download")}<span>Install</span></button>`
          : `<a class="btn btn-light" href="${esc(a.match.url)}" download data-download>${icon("download")}<span>Get it</span></a>`) : ""}
        <a class="btn btn-glass" href="/apps/${esc(a.slug)}" data-link>Learn more</a>
      </div>
    </div>
    <div class="banner-art" aria-hidden="true">
      <span class="banner-mark">${a.iconUrl ? icon(type.icon) : logoMark(a)}</span>
      <span class="banner-ring"></span><span class="banner-ring outer"></span>
      <span class="banner-tile${a.iconUrl ? " has-img" : ""}">${a.iconUrl ? `<img src="${esc(a.iconUrl)}" alt="">` : logoMark(a)}</span>
      ${chips.map((c, i) => `<span class="banner-chip c${i + 1}">${c}</span>`).join("")}
    </div>
  </article>`;
}

/** A banner an admin made: their own title, words, picture and link. */
export function customBanner(b, index) {
  const img = b.imageUrl ? url(b.imageUrl) : "";
  const external = /^https?:/i.test(b.link ?? "");
  const target = external ? 'target="_blank" rel="noopener"' : "data-link";
  const tone = (b.tone ?? 0) % TONES.length;
  const imageOnly = img && b.showText === false;
  const body = imageOnly ? "" : `<div class="banner-copy">
      <h2>${esc(b.title)}</h2>${b.subtitle ? `<p>${esc(b.subtitle)}</p>` : ""}
      ${b.link ? `<div class="banner-actions"><a class="btn btn-light" href="${esc(b.link)}" ${target}><span>${esc(b.linkLabel || "Learn more")}</span>${icon(external ? "external-link" : "arrow-right", "icon-sm")}</a></div>` : ""}
    </div>`;
  // With no picture, Kofra draws the same rings and glass tile as its app banners, around a megaphone.
  const art = img ? "" : `<div class="banner-art" aria-hidden="true">
      <span class="banner-mark">${icon("megaphone")}</span>
      <span class="banner-ring"></span><span class="banner-ring outer"></span>
      <span class="banner-tile">${icon("megaphone")}</span>
    </div>`;
  const inner = `${img ? `<img class="banner-bg" src="${esc(img)}" alt="${imageOnly ? esc(b.title) : ""}">` : ""}${body}${art}`;
  return `<article class="banner banner-custom${img ? " has-image" : ""}${imageOnly ? " image-only" : ""}" style="--b1:${TONES[tone][0]};--b2:${TONES[tone][1]}" data-index="${index}" aria-roledescription="slide" aria-label="${esc(b.title)}">
    ${imageOnly && b.link ? `<a class="banner-cover" href="${esc(b.link)}" ${target}>${inner}</a>` : inner}
  </article>`;
}

/** Horizontally scrolling row with previous/next buttons. */
export function shelf(id, title, subtitle, items, render = appCard) {
  if (!items.length) return "";
  return `<section class="section shelf" id="${id}">
    <div class="section-head"><div><h2>${esc(title)}</h2>${subtitle ? `<p class="text-muted">${esc(subtitle)}</p>` : ""}</div>
      <div class="shelf-nav"><button class="btn btn-ghost btn-icon btn-sm" type="button" data-scroll="${id}:-1" aria-label="Scroll ${esc(title)} left">${icon("chevron-left")}</button>
      <button class="btn btn-ghost btn-icon btn-sm" type="button" data-scroll="${id}:1" aria-label="Scroll ${esc(title)} right">${icon("chevron-right")}</button></div></div>
    <div class="shelf-track" data-track="${id}">${items.map(render).join("")}</div>
  </section>`;
}

/* ---------- charts ---------- */

/**
 * Line chart. series: [{ label, values, color, dashed? }] where color is any CSS colour (tokens
 * welcome); the first series gets a soft area fill. The SVG stretches to the card, so text lives
 * in HTML (it would distort inside a stretched SVG) and strokes don't scale.
 */
export function lineChart(series, labels, { height = 200 } = {}) {
  const max = Math.max(1, ...series.flatMap((s) => s.values));
  const mag = 10 ** Math.floor(Math.log10(max / 4));
  const top = max <= 4 ? 4 : Math.ceil(max / 4 / mag) * mag * 4;
  const n = Math.max(1, labels.length - 1);
  const x = (i) => (i / n) * 1000;
  const y = (v) => 100 - (v / top) * 100;
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  const grid = ticks.map((f) => `<line x1="0" x2="1000" y1="${y(f * top)}" y2="${y(f * top)}" vector-effect="non-scaling-stroke"/>`).join("");
  const paths = series.map((s, k) => {
    const pts = s.values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(2)}`).join("L");
    const area = k === 0 ? `<path d="M${pts}L1000,100L0,100Z" style="fill:${s.color};opacity:.1"/>` : "";
    return `${area}<path d="M${pts}" style="stroke:${s.color}" ${s.dashed ? 'stroke-dasharray="4 4"' : ""} vector-effect="non-scaling-stroke"/>`;
  }).join("");
  const step = Math.ceil(labels.length / 6);
  const xl = labels.map((l, i) => (i % step === 0 || i === labels.length - 1) && !(i !== labels.length - 1 && labels.length - 1 - i < step / 2)
    ? `<span style="left:${(i / n) * 100}%">${esc(l)}</span>` : "").join("");
  return `<figure class="chart" style="--chart-h:${height}px" role="img" aria-label="${esc(series.map((s) => s.label).join(", "))} over time">
      <div class="chart-y" aria-hidden="true">${ticks.map((f) => `<span style="bottom:${f * 100}%">${compact(Math.round(f * top))}</span>`).join("")}</div>
      <svg class="chart-plot" viewBox="0 0 1000 100" preserveAspectRatio="none" aria-hidden="true"><g class="chart-grid">${grid}</g><g class="chart-lines">${paths}</g></svg>
      <div class="chart-x" aria-hidden="true">${xl}</div>
    </figure>
    <div class="legend">${series.map((s) => `<span><i style="background:${s.color}"></i>${esc(s.label)}</span>`).join("")}</div>`;
}
