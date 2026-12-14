import { OS, TABLE_HEAD, api, appRowHTML, appTile, emptyState, esc, getButton, icon, osLabel, platformLabel, timeAgo, typeOf } from "/assets/ui.js";

const DEVICE_KEY = "kofra.device";

export async function render(view, ctx) {
  ctx.setTitle("Discover");
  ctx.setCrumbs([["Discover"]]);
  const params = new URLSearchParams(location.search);

  // A visitor can override the detected device; remembered in this browser.
  let override = null;
  try { override = JSON.parse(localStorage.getItem(DEVICE_KEY) ?? "null"); } catch { /* storage unavailable */ }
  const query = (o) => (o ? `?os=${o.os}&arch=${o.arch}` : "");
  let data = await api(`/api/v1/apps${query(override)}`);
  const apps = () => data.items;

  view.innerHTML = `
    <div class="page-head">
      <div>
        <h1>Discover</h1>
        <p>${esc(ctx.store.tagline ?? "Every app published to this store, at its latest approved version.")}</p>
      </div>
    </div>
    <div class="device-bar" id="device"></div>
    <section class="section" id="featured-section" hidden>
      <div class="section-head"><h2>Recently updated</h2></div>
      <div class="featured" id="featured"></div>
    </section>
    <section class="section">
      <div class="section-head"><h2>All apps</h2></div>
      <div class="card">
        <div class="toolbar">
          <label class="input-icon">
            <span class="sr-only">Filter apps</span>${icon("search", "icon-sm")}
            <input class="input" id="q" type="search" placeholder="Filter by name, publisher…" autocomplete="off">
          </label>
          <label><span class="sr-only">Type</span><select class="select" id="type"><option value="">All types</option></select></label>
          <label><span class="sr-only">Platform</span><select class="select" id="platform">
            <option value="device">Available for my device</option><option value="">All platforms</option>
          </select></label>
          <label><span class="sr-only">Sort</span><select class="select" id="sort">
            <option value="device">Best for my device</option><option value="updated">Recently updated</option>
            <option value="installs">Most installed</option><option value="rating">Top rated</option><option value="name">Name</option>
          </select></label>
          <span class="meta num" id="count"></span>
        </div>
        <div class="table-wrap"><table id="table"></table></div>
        <div id="empty" hidden></div>
      </div>
    </section>`;
  const $ = (id) => view.querySelector(`#${id}`);

  function renderDevice() {
    const c = data.client;
    const available = apps().filter((a) => a.match).length;
    $("device").innerHTML = `
      <span class="device-ico">${icon((OS[c.os] ?? OS.any).icon)}</span>
      <div class="device-text"><b>${c.os === "any" ? "Your device wasn't recognised" : `Showing builds for ${esc(platformLabel(c))}`}</b>
        <span>${available} of ${apps().length} apps have a build for this device.${override ? " (Chosen by you.)" : " Detected automatically."}</span></div>
      <label class="device-pick"><span class="sr-only">Device</span>
        <select class="select" id="device-select">
          <option value="">Detect automatically</option>
          ${[["windows", "x64"], ["windows", "arm64"], ["macos", "arm64"], ["macos", "x64"], ["linux", "x64"], ["linux", "arm64"], ["android", "any"]]
            .map(([os, arch]) => `<option value="${os}:${arch}" ${override?.os === os && override?.arch === arch ? "selected" : ""}>${esc(platformLabel({ os, arch }))}</option>`).join("")}
        </select>
      </label>`;
    $("device-select").addEventListener("change", async (e) => {
      const v = e.target.value;
      override = v ? { os: v.split(":")[0], arch: v.split(":")[1] } : null;
      try { v ? localStorage.setItem(DEVICE_KEY, JSON.stringify(override)) : localStorage.removeItem(DEVICE_KEY); } catch { /* ignore */ }
      data = await api(`/api/v1/apps${query(override)}`);
      renderAll();
    });
  }

  function renderFeatured() {
    const recent = [...apps()].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))).slice(0, 3);
    $("featured-section").hidden = !recent.length;
    $("featured").innerHTML = recent.map((a) => `
      <article class="card feature">
        <a class="feature-head" href="/apps/${esc(a.slug)}" data-link>${appTile(a)}<div><b>${esc(a.name)}</b><span>${esc(a.publisher ?? "")}</span></div></a>
        <p>${esc(a.summary)}</p>
        <div class="feature-foot">
          <span class="badge"><span class="mono">${esc(a.version)}</span></span>
          <span>Updated ${esc(timeAgo(a.updatedAt))}</span>
          ${getButton(a)}
        </div>
      </article>`).join("");
  }

  function renderTable() {
    const q = $("q").value.trim().toLowerCase();
    const type = $("type").value;
    const onlyDevice = $("platform").value === "device";
    const sort = $("sort").value;
    let rows = apps().filter((a) =>
      (!type || a.type === type) &&
      (!onlyDevice || a.match || data.client.os === "any") &&
      (!q || `${a.name} ${a.summary} ${a.publisher ?? ""}`.toLowerCase().includes(q)));
    const by = {
      device: (a, b) => Number(!!b.match) - Number(!!a.match) || String(b.updatedAt).localeCompare(String(a.updatedAt)),
      updated: (a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)),
      installs: (a, b) => b.downloads - a.downloads,
      rating: (a, b) => b.rating - a.rating || b.ratingCount - a.ratingCount,
      name: (a, b) => a.name.localeCompare(b.name),
    };
    rows = rows.sort(by[sort]);
    $("count").textContent = apps().length ? `${rows.length} of ${apps().length} apps` : "";
    $("table").innerHTML = rows.length ? TABLE_HEAD + `<tbody>${rows.map((a) => appRowHTML(a)).join("")}</tbody>` : "";
    $("empty").hidden = rows.length > 0;
    if (rows.length) return;
    if (!apps().length) {
      const canPublish = ctx.user && ctx.user.role !== "member";
      $("empty").innerHTML = emptyState("inbox", "Nothing published yet",
        `When the first release is approved it appears here for everyone in ${esc(ctx.store.name)}.`,
        canPublish ? `<a class="btn btn-primary" href="/publish" data-link>${icon("upload")}<span>Publish an app</span></a>` : "");
    } else if (onlyDevice && !q && !type) {
      $("empty").innerHTML = emptyState("monitor", `No apps for ${esc(osLabel(data.client.os))} yet`, "Switch to all platforms to see everything in the store.",
        `<button class="btn btn-secondary" type="button" data-action="all">Show all platforms</button>`);
    } else {
      $("empty").innerHTML = emptyState("search", "No apps match", "Try another name, or clear the filters.",
        `<button class="btn btn-secondary" type="button" data-action="clear">Clear filters</button>`);
    }
  }

  function renderAll() {
    const present = new Set(apps().map((a) => a.type));
    const keep = $("type").value;
    $("type").innerHTML = `<option value="">All types</option>` + ctx.store.enabledAppTypes.filter((t) => present.has(t))
      .map((t) => `<option value="${esc(t)}">${esc(typeOf(t).plural)}</option>`).join("");
    $("type").value = keep;
    renderDevice();
    renderFeatured();
    renderTable();
  }

  for (const id of ["q", "type", "platform", "sort"]) $(id).addEventListener(id === "q" ? "input" : "change", renderTable);
  view.addEventListener("click", (e) => {
    if (e.target.closest('[data-action="clear"]')) { $("q").value = ""; $("type").value = ""; renderTable(); }
    if (e.target.closest('[data-action="all"]')) { $("platform").value = ""; renderTable(); }
  });
  if (data.client.os === "any") $("platform").value = "";
  renderAll();
  if (params.get("focus")) $("q").focus();
}
