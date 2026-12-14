/** Shared pieces of the Kofra UI. Plain ES modules; no build step. */

export const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export const icon = (name, cls = "") =>
  `<svg class="icon ${cls}" aria-hidden="true"><use href="/assets/icons.svg#i-${name}"></use></svg>`;

/** The Kofra crate mark. Stores without their own logo show it on their brand colour. */
export const crateMark = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9h16v9.5a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5z"/><path d="M3 5.5A1.5 1.5 0 0 1 4.5 4h15A1.5 1.5 0 0 1 21 5.5V9H3z"/><path d="M10 13h4"/></svg>`;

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
  return `<span class="app-tile ${size}" data-tone="${t.tone}">${icon(t.icon)}</span>`;
}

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

export function sidebarHTML({ storeName, path = "/", user, counts = {} }) {
  const role = user?.role ?? "member";
  const link = (href, label, ic, count) => {
    const current = href === "/" ? path === "/" || path.startsWith("/apps/") : path === href || path.startsWith(href + "/");
    return `<a href="${href}" data-link ${current ? 'aria-current="page"' : ""}>${icon(ic)}<span>${label}</span>${count ? `<span class="count">${count}</span>` : ""}</a>`;
  };
  const publishing = role !== "member"
    ? `<nav class="nav-group nav" aria-label="Publishing"><div class="nav-title">Publishing</div>
        ${link("/my-apps", "My apps", "package")}
        ${link("/publish", "Publish an app", "upload")}
      </nav>` : "";
  const admin = role === "admin"
    ? `<nav class="nav-group nav" aria-label="Admin"><div class="nav-title">Admin</div>
        ${link("/admin", "Overview", "chart-column")}
        ${link("/admin/review", "Review queue", "clipboard-check", counts.review)}
        ${link("/admin/users", "People", "users")}
        ${link("/admin/settings", "Settings", "settings")}
      </nav>` : "";
  return `
    <a class="store-switch" href="/" data-link aria-label="${esc(storeName)} home">
      <span class="store-logo">${crateMark}</span>
      <span style="min-width:0"><span class="name">${esc(storeName)}</span><span class="sub">App store</span></span>
    </a>
    <nav class="nav-group nav" aria-label="Browse">${link("/", "Discover", "compass")}</nav>
    ${publishing}
    ${admin}
    <div class="sidebar-foot">
      ${user ? `<a class="user" href="/account" data-link><span class="avatar">${esc(initials(user.name || user.email))}</span>
        <span class="who"><b>${esc(user.name || user.email.split("@")[0])}</b><span>${esc(user.email)}</span></span></a>` : ""}
    </div>`;
}

export function topbarHTML(crumbs, { showPublish = true } = {}) {
  const items = (Array.isArray(crumbs) ? crumbs : [[crumbs]]).map(([label, href], i, all) =>
    i === all.length - 1 ? `<span aria-current="page">${esc(label)}</span>` : `<a href="${href}" data-link>${esc(label)}</a>${icon("chevron-right")}`).join("");
  return `
    <button class="btn btn-ghost btn-icon btn-sm menu-btn" type="button" aria-label="Open navigation" data-action="nav">${icon("list")}</button>
    <div class="crumbs">${items}</div>
    <button class="search-trigger" type="button" data-action="search">${icon("search", "icon-sm")}<span>Search apps…</span><kbd>⌘K</kbd></button>
    ${showPublish ? `<a class="btn btn-primary btn-sm" href="/publish" data-link>${icon("upload")}<span>Publish</span></a>` : ""}`;
}

/* ---------- catalogue rows ---------- */

export function getButton(a, cls = "btn-secondary btn-sm") {
  if (a.match) {
    return `<a class="btn ${cls}" href="${esc(a.match.url)}" download data-download title="${esc(a.match.fileName)}">${icon("download")}<span>Get</span></a>`;
  }
  return `<a class="btn btn-ghost btn-sm" href="/apps/${esc(a.slug)}" data-link>View</a>`;
}

export function appRowHTML(a, now = Date.now()) {
  const t = typeOf(a.type);
  const platforms = (a.platforms ?? []).map((p) => `<span title="${esc(osLabel(p))}">${icon((OS[p] ?? OS.any).icon, "icon-sm")}</span>`).join("");
  return `<tr data-href="/apps/${esc(a.slug)}">
    <td><a class="cell-app" href="/apps/${esc(a.slug)}" data-link>${appTile(a, "sm")}<div style="min-width:0"><b>${esc(a.name)}</b><span>${esc(a.summary)}</span></div></a></td>
    <td class="col-type"><span class="badge">${icon(t.icon)}${esc(t.label)}</span></td>
    <td><span class="version"><span class="mono">${esc(a.version ?? "–")}</span>${a.channel && a.channel !== "stable" ? `<span class="badge badge-info">${esc(a.channel)}</span>` : ""}</span></td>
    <td class="col-platforms"><span class="platforms">${platforms}</span></td>
    <td class="col-rating">${a.ratingCount ? `<span class="rating-inline">${icon("star", "icon-sm")}${(+a.rating).toFixed(1)}</span>` : `<span class="text-subtle">–</span>`}</td>
    <td class="col-updated text-muted">${esc(timeAgo(a.updatedAt, now))}</td>
    <td class="right col-downloads text-muted num">${a.downloads ? compact(a.downloads) : "–"}</td>
    <td class="right">${getButton(a)}</td>
  </tr>`;
}

export const TABLE_HEAD = `<thead><tr>
  <th>App</th><th class="col-type">Type</th><th>Version</th><th class="col-platforms">Platforms</th><th class="col-rating">Rating</th>
  <th class="col-updated">Updated</th><th class="right col-downloads">Installs</th><th class="right"><span class="sr-only">Actions</span></th>
</tr></thead>`;
