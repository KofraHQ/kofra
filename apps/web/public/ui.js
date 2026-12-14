/** Shared pieces of the Kofra UI. Plain ES modules; no build step. */

export const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export const icon = (name, cls = "") =>
  `<svg class="icon ${cls}" aria-hidden="true"><use href="/assets/icons.svg#i-${name}"></use></svg>`;

/** The Kofra crate mark. Stores without their own logo show it on their brand colour. */
export const crateMark = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9h16v9.5a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5z"/><path d="M3 5.5A1.5 1.5 0 0 1 4.5 4h15A1.5 1.5 0 0 1 21 5.5V9H3z"/><path d="M10 13h4"/></svg>`;

export const APP_TYPES = {
  generic: { label: "File", plural: "Files", icon: "file-archive", tone: 0 },
  windows: { label: "Windows", plural: "Windows", icon: "monitor", tone: 2 },
  macos: { label: "macOS", plural: "macOS", icon: "laptop", tone: 0 },
  linux: { label: "Linux", plural: "Linux", icon: "terminal", tone: 0 },
  android: { label: "Android", plural: "Android", icon: "smartphone", tone: 3 },
  ios: { label: "iOS", plural: "iOS", icon: "tablet-smartphone", tone: 0 },
  "vscode-extension": { label: "VS Code", plural: "VS Code extensions", icon: "code-xml", tone: 2 },
  python: { label: "Python", plural: "Python packages", icon: "file-code", tone: 1 },
  firmware: { label: "Firmware", plural: "Firmware", icon: "cpu", tone: 1 },
  web: { label: "Web app", plural: "Web apps", icon: "globe", tone: 3 },
  "mcp-server": { label: "MCP server", plural: "MCP servers", icon: "plug", tone: 4 },
  "browser-extension": { label: "Extension", plural: "Browser extensions", icon: "puzzle", tone: 5 },
};
export const typeOf = (id) => APP_TYPES[id] ?? { label: id, plural: id, icon: "box", tone: 0 };

export function timeAgo(iso, now = Date.now()) {
  const s = Math.max(0, (now - Date.parse(iso)) / 1000);
  if (s < 60) return "just now";
  const units = [["minute", 60], ["hour", 3600], ["day", 86400], ["week", 604800], ["month", 2629800], ["year", 31557600]];
  let [unit, size] = units[0];
  for (const u of units) if (s >= u[1]) [unit, size] = u;
  return new Intl.RelativeTimeFormat("en", { numeric: "auto" }).format(-Math.floor(s / size), unit);
}
export const compact = (n) => new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(n);
export const initials = (s) => s.split(/[\s@._-]+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase()).join("");

export function appTile(type, size = "") {
  const t = typeOf(type);
  return `<span class="app-tile ${size}" data-tone="${t.tone}">${icon(t.icon)}</span>`;
}

export function sidebarHTML({ storeName, current = "discover", counts = {}, user }) {
  const link = (id, label, ic, count) =>
    `<a href="#" ${id === current ? 'aria-current="page"' : ""}>${icon(ic)}<span>${label}</span>${count != null ? `<span class="count">${count}</span>` : ""}</a>`;
  return `
    <button class="store-switch" type="button" aria-label="Store menu">
      <span class="store-logo">${crateMark}</span>
      <span style="min-width:0"><span class="name">${esc(storeName)}</span><span class="sub">App store</span></span>
      ${icon("chevrons-up-down")}
    </button>
    <nav class="nav-group nav" aria-label="Browse">
      ${link("discover", "Discover", "compass")}
      ${link("categories", "Categories", "layout-grid")}
      ${link("updates", "Updates", "history", counts.updates)}
      ${link("installed", "Installed", "download")}
    </nav>
    <nav class="nav-group nav" aria-label="Publishing">
      <div class="nav-title">Publishing</div>
      ${link("my-apps", "My apps", "package")}
      ${link("releases", "Releases", "layers", counts.review)}
      ${link("integrations", "CI & MCP", "git-branch")}
    </nav>
    <div class="sidebar-foot">
      <nav class="nav" aria-label="Store">${link("settings", "Settings", "settings")}${link("members", "Members", "users")}</nav>
      ${user ? `<div class="user"><span class="avatar">${esc(initials(user.name || user.email))}</span><span class="who"><b>${esc(user.name || "Admin")}</b><span>${esc(user.email)}</span></span></div>` : ""}
    </div>`;
}

export function topbarHTML(crumb) {
  return `
    <button class="btn btn-ghost btn-icon btn-sm menu-btn" type="button" aria-label="Open navigation" data-action="nav">${icon("list")}</button>
    <div class="crumbs"><span>Store</span>${icon("chevron-right")}<span aria-current="page">${esc(crumb)}</span></div>
    <button class="search-trigger" type="button" data-action="search">${icon("search", "icon-sm")}<span>Search apps…</span><kbd>⌘K</kbd></button>
    <a class="btn btn-primary btn-sm" href="#publish">${icon("upload")}<span>Publish</span></a>`;
}

export function appRowHTML(a, now = Date.now()) {
  const t = typeOf(a.type);
  return `<tr>
    <td><div class="cell-app">${appTile(a.type, "sm")}<div style="min-width:0"><b>${esc(a.name)}</b><span>${esc(a.summary)}</span></div></div></td>
    <td class="col-type"><span class="badge">${icon(t.icon)}${esc(t.label)}</span></td>
    <td><span class="version"><span class="mono">${esc(a.version)}</span>${a.signed ? `<span title="Signature verified">${icon("shield-check")}</span>` : ""}${a.channel !== "stable" ? `<span class="badge badge-info">${esc(a.channel)}</span>` : ""}</span></td>
    <td class="col-publisher text-muted">${esc(a.publisher)}</td>
    <td class="col-updated text-muted">${esc(timeAgo(a.updatedAt, now))}</td>
    <td class="right col-downloads text-muted num">${a.downloads ? compact(a.downloads) : "–"}</td>
    <td class="right"><button class="btn btn-secondary btn-sm" type="button">${icon("download")}<span>Get</span></button></td>
  </tr>`;
}

export const TABLE_HEAD = `<thead><tr>
  <th>App</th><th class="col-type">Type</th><th>Version</th><th class="col-publisher">Publisher</th>
  <th class="col-updated">Updated</th><th class="right col-downloads">Installs</th><th class="right"><span class="sr-only">Actions</span></th>
</tr></thead>`;
