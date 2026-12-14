import { TABLE_HEAD, appRowHTML, appTile, esc, icon, sidebarHTML, timeAgo, topbarHTML, typeOf } from "/assets/ui.js";

const status = await fetch("/api/v1/setup/status").then((r) => r.json());
if (status.setupRequired) {
  location.replace("/setup");
  await new Promise(() => {});
}

const [store, catalogue] = await Promise.all([
  fetch("/api/v1/store").then((r) => r.json()),
  fetch("/api/v1/apps").then((r) => r.json()),
]);
const apps = catalogue.items;
const $ = (id) => document.getElementById(id);

document.title = `Discover · ${store.name}`;
$("sidebar").innerHTML = sidebarHTML({
  storeName: store.name,
  counts: { updates: apps.filter((a) => Date.now() - Date.parse(a.updatedAt) < 7 * 864e5).length || null },
});
$("topbar").innerHTML = topbarHTML("Discover");
if (store.tagline) $("lead").textContent = store.tagline;

// Navigation drawer on small screens.
document.addEventListener("click", (e) => {
  const shell = $("shell");
  if (e.target.closest('[data-action="nav"]')) shell.toggleAttribute("data-nav-open");
  else if (shell.hasAttribute("data-nav-open") && !e.target.closest(".sidebar")) shell.removeAttribute("data-nav-open");
});
// ⌘K / Ctrl+K and "/" focus the filter.
const focusSearch = () => { $("q").focus(); $("q").select(); };
document.addEventListener("keydown", (e) => {
  if ((e.key === "k" && (e.metaKey || e.ctrlKey)) || (e.key === "/" && document.activeElement?.tagName !== "INPUT")) {
    e.preventDefault();
    focusSearch();
  }
});
document.querySelector('[data-action="search"]').addEventListener("click", focusSearch);

// Featured: the three most recently updated apps.
if (apps.length) {
  $("featured-section").hidden = false;
  $("featured").innerHTML = apps.slice(0, 3).map((a) => `
    <article class="card feature">
      <div class="feature-head">${appTile(a.type)}<div><b>${esc(a.name)}</b><span>${esc(a.publisher)}</span></div></div>
      <p>${esc(a.summary)}</p>
      <div class="feature-foot">
        <span class="badge"><span class="mono">${esc(a.version)}</span></span>
        <span>Updated ${esc(timeAgo(a.updatedAt))}</span>
        <button class="btn btn-secondary btn-sm" type="button">${icon("download")}<span>Get</span></button>
      </div>
    </article>`).join("");
}

// Type filter only lists types this store accepts and that have apps.
const present = new Set(apps.map((a) => a.type));
for (const id of store.enabledAppTypes.filter((t) => present.has(t))) {
  $("type").insertAdjacentHTML("beforeend", `<option value="${esc(id)}">${esc(typeOf(id).plural)}</option>`);
}

function render() {
  const q = $("q").value.trim().toLowerCase();
  const type = $("type").value;
  const sort = $("sort").value;
  let rows = apps.filter((a) => (!type || a.type === type) && (!q || `${a.name} ${a.summary} ${a.publisher}`.toLowerCase().includes(q)));
  rows = rows.sort(
    sort === "name" ? (a, b) => a.name.localeCompare(b.name)
    : sort === "installs" ? (a, b) => b.downloads - a.downloads
    : (a, b) => b.updatedAt.localeCompare(a.updatedAt),
  );

  $("count").textContent = apps.length ? `${rows.length} of ${apps.length} apps` : "";
  $("table").innerHTML = rows.length ? TABLE_HEAD + `<tbody>${rows.map((a) => appRowHTML(a)).join("")}</tbody>` : "";
  $("empty").hidden = rows.length > 0;
  if (!rows.length) $("empty").innerHTML = apps.length ? noMatches() : firstRun();
}

const noMatches = () => `
  <div class="empty">
    <div class="empty-icon">${icon("search", "icon-lg")}</div>
    <h3>No apps match</h3>
    <p>Try another name, or clear the filters.</p>
    <button class="btn btn-secondary" type="button" data-action="clear">Clear filters</button>
  </div>`;

const firstRun = () => `
  <div class="empty">
    <div class="empty-icon">${icon("inbox", "icon-lg")}</div>
    <h3>Nothing published yet</h3>
    <p>When the first release is approved it appears here for everyone in ${esc(store.name)}.</p>
    <a class="btn btn-primary" href="#">${icon("upload")}<span>Publish an app</span></a>
    <div class="ways">
      <div class="way">${icon("upload")}<b>From the browser</b><p>Upload a file. AI drafts the listing for you to check.</p></div>
      <div class="way">${icon("git-branch")}<b>From CI</b><p>Releases publish when a tag is pushed.</p><code>uses: kofra/publish@v1</code></div>
      <div class="way">${icon("square-terminal")}<b>From your laptop</b><p>Use the CLI or any MCP client.</p><code>kofra publish ./dist</code></div>
    </div>
  </div>`;

$("q").addEventListener("input", render);
$("type").addEventListener("change", render);
$("sort").addEventListener("change", render);
document.addEventListener("click", (e) => {
  if (e.target.closest('[data-action="clear"]')) { $("q").value = ""; $("type").value = ""; render(); }
});
render();

