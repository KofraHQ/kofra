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

/** Whether a sidebar link is the page being shown (the Discover link also covers app pages). */
export const isCurrentPath = (href, path) =>
  href === "/" || href === "/admin" ? path === href : href === "/browse" ? path === "/browse" || path.startsWith("/apps/") : path === href || path.startsWith(href + "/");

export const crateMark = `<svg class="kofra-bag" viewBox="0 0 120 120" aria-hidden="true"><defs><linearGradient id="kbwg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#FFFFFF"/><stop offset="1" stop-color="#E9EDF2"/></linearGradient></defs><g><path d="M38 40V33a22 19 0 0 1 44 0V40" fill="none" stroke="#94A3B8" stroke-width="9.5" stroke-linecap="round"/><path d="M38 40V33a22 19 0 0 1 44 0V40" fill="none" stroke="#FFFFFF" stroke-width="5" stroke-linecap="round"/><path d="M27 34H93Q99 34 99.6 40L104.6 98Q105.4 108 95 108H25Q14.6 108 15.4 98L20.4 40Q21 34 27 34Z" fill="url(#kbwg)" stroke="#94A3B8" stroke-width="2.5"/><path d="M27 34H93Q99 34 99.6 40L100.4 48H19.6L20.4 40Q21 34 27 34Z" fill="#DDE3EA"/><path d="M27 34H93Q99 34 99.6 40L104.6 98Q105.4 108 95 108H25Q14.6 108 15.4 98L20.4 40Q21 34 27 34Z" fill="none" stroke="#94A3B8" stroke-width="2.5"/><path d="M47 56H73A4 4 0 0 1 77 60V72A4 4 0 0 1 73 76H47A4 4 0 0 1 43 72V60A4 4 0 0 1 47 56ZM48.75 61H71.25A1.75 1.75 0 0 1 73 62.75V62.75A1.75 1.75 0 0 1 71.25 64.5H48.75A1.75 1.75 0 0 1 47 62.75V62.75A1.75 1.75 0 0 1 48.75 61Z" fill="#F59E0B" fill-rule="evenodd"/><path d="M37 79H83A4 4 0 0 1 87 83V96A4 4 0 0 1 83 100H37A4 4 0 0 1 33 96V83A4 4 0 0 1 37 79ZM38.75 84H81.25A1.75 1.75 0 0 1 83 85.75V85.75A1.75 1.75 0 0 1 81.25 87.5H38.75A1.75 1.75 0 0 1 37 85.75V85.75A1.75 1.75 0 0 1 38.75 84Z" fill="#172033" fill-rule="evenodd"/></g></svg>`;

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
  const t = typeOf(app.type ?? app);
  return `<span class="app-tile ${size}" style="background:${gradient(toneOf(app.slug ?? app.name ?? app.type))}">${icon(t.icon)}</span>`;
}

/* ---------- Kofra Desktop ---------- */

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
    <button class="search-trigger" type="button" data-action="search">${icon("search", "icon-sm")}<span>Search apps…</span><kbd>⌘K</kbd></button>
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
    <td class="col-version"><span class="version"><span class="mono">${esc(a.version ?? "–")}</span>${a.channel && a.channel !== "stable" ? `<span class="badge">${esc(a.channel)}</span>` : ""}</span></td>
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

export function banner(a, index) {
  const tone = a.promotedAt ? a.promoTone ?? 0 : toneOf(a.slug);
  return `<article class="banner" style="background:${gradient(tone)}" data-index="${index}" aria-roledescription="slide">
    <div class="banner-copy">
      <span class="banner-kicker">${a.promotedAt ? "Featured" : "Popular"} · ${esc(typeOf(a.type).label)}</span>
      <h2>${esc(a.promoHeadline || a.name)}</h2>
      <p>${esc(a.promoHeadline ? `${a.name} — ${a.summary}` : a.summary)}</p>
      <div class="banner-actions">
        ${a.match ? (desktop
          ? `<button class="btn btn-light" type="button" data-install="${esc(a.slug)}">${icon("download")}<span>Install</span></button>`
          : `<a class="btn btn-light" href="${esc(a.match.url)}" download data-download>${icon("download")}<span>Get it</span></a>`) : ""}
        <a class="btn btn-glass" href="/apps/${esc(a.slug)}" data-link>Learn more</a>
      </div>
    </div>
    <div class="banner-art" aria-hidden="true">
      <span class="banner-tile">${a.iconUrl ? `<img src="${esc(a.iconUrl)}" alt="">` : icon(typeOf(a.type).icon)}</span>
    </div>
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
