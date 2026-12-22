import { api, appTile, bytes, esc, icon, OS, platformLabel, timeAgo, toast, url } from "/assets/ui.js";

/*
 * Import from a folder: an admin picks a folder on the server, an S3 bucket or an SMB share, sees the apps and versions
 * Kofra reads from the folder and file names, ticks what to bring in, and imports it. Sources used before are listed
 * with their watch setting, so new installers dropped into them are imported every few minutes. Secrets (an S3 secret
 * key, an SMB password) are sent once and never come back to the browser.
 */

const KIND = { local: ["folder", "Folder"], s3: ["cloud", "S3 bucket"], smb: ["server", "SMB share"] };
const TABS = [["local", "Folder on this server", "folder"], ["s3", "S3 bucket", "cloud"], ["smb", "SMB share", "server"]];
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** \\nas\share\folder, //nas/share/folder or smb://nas:4450/share/folder → its parts. */
function parseSmb(raw) {
  const m = /^(?:smb:)?[\\/]{2}([^\\/]+)[\\/]+([^\\/]+)(?:[\\/]+(.*))?$/i.exec(raw.trim());
  if (!m) return null;
  const [host, port] = m[1].split(":");
  return { host, port: port ? Number(port) : undefined, share: m[2], path: (m[3] ?? "").replace(/\\/g, "/").replace(/\/+$/, "") };
}
const smbAddress = (l) => `\\\\${l.host}${l.port && l.port !== 445 ? `:${l.port}` : ""}\\${l.share}${l.path ? `\\${l.path.replace(/\//g, "\\")}` : ""}`;

export async function render(view, ctx) {
  ctx.setTitle("Import from a folder");
  ctx.setCrumbs([["Admin"], ["Import from a folder"]]);
  let data = await api("/api/v1/imports");
  let plan = null;
  /** What the preview came from: { sourceId } or { path }. */
  let from = null;
  let tab = data.roots.length ? "local" : "s3";
  /** A saved S3 or SMB source being edited, so its fields are filled in. */
  let editing = null;

  const TREE = `<pre class="import-tree" aria-label="An example folder and how it's read"><span>installers/</span>
  <span>Windows/</span>          <em>platform</em>
    <span>Engineering/</span>    <em>category</em>
      Fleet-Flasher-2.4.1-x64.msi
      <em>app, version and CPU from the name</em>
  <span>Linux/</span>
    <span>Tools/</span>
      <span>Drive Tuner/</span>  <em>app</em>
        <span>5.1/</span>        <em>version</em>
          drive-tuner.deb</pre>`;

  const keep = (has) => (has ? "Saved. Leave empty to keep it." : "");

  const localForm = () => !data.roots.length ? `
      <div class="import-off">${icon("folder")}<div><b>Folders on this server are off</b>
        <p>Kofra only reads folders the server allows. Set <code>KOFRA_IMPORT_DIRS</code> to the folders admins may import from, such as a mounted NAS share.</p>
        <a class="btn btn-secondary btn-sm" href="${url("/console/server")}" data-link>${icon("box")}<span>Open server settings</span></a></div></div>` : `
      <p class="help">Any folder inside ${data.roots.map((r) => `<code>${esc(r)}</code>`).join(" or ")}.</p>
      <div class="import-pick">
        <div class="field"><label class="label" for="path">Folder on the server</label>
          <input class="input mono" id="path" name="path" list="roots" value="${esc(from?.path ?? data.roots[0] ?? "")}" autocomplete="off" spellcheck="false">
          <datalist id="roots">${[...data.roots, ...data.sources.filter((s) => s.kind === "local").map((s) => s.path)].map((r) => `<option value="${esc(r)}">`).join("")}</datalist></div>
        <button class="btn btn-primary" type="submit">${icon("search")}<span>Look in this folder</span></button>
      </div>`;

  const s3Form = () => {
    const l = editing?.kind === "s3" ? editing.location : {};
    return `
      <p class="help">Amazon S3, MinIO, Cloudflare R2, Backblaze B2, Wasabi or another S3-compatible service. Kofra only lists and reads: give it a key that can't change anything.</p>
      <div class="row2">
        <div class="field"><label class="label" for="s3-bucket">Bucket</label><input class="input mono" id="s3-bucket" name="bucket" value="${esc(l.bucket ?? "")}" autocomplete="off" spellcheck="false" placeholder="installers"></div>
        <div class="field"><label class="label" for="s3-prefix">Folder in the bucket <span class="optional">(optional)</span></label><input class="input mono" id="s3-prefix" name="prefix" value="${esc(l.prefix ?? "")}" autocomplete="off" spellcheck="false" placeholder="nas/installers"></div>
      </div>
      <div class="row2">
        <div class="field"><label class="label" for="s3-endpoint">Endpoint <span class="optional">(not for Amazon S3)</span></label><input class="input mono" id="s3-endpoint" name="endpoint" value="${esc(l.endpoint ?? "")}" autocomplete="off" spellcheck="false" placeholder="https://minio.internal:9000"></div>
        <div class="field"><label class="label" for="s3-region">Region</label><input class="input mono" id="s3-region" name="region" value="${esc(l.region ?? "us-east-1")}" autocomplete="off" spellcheck="false"></div>
      </div>
      <div class="row2">
        <div class="field"><label class="label" for="s3-key">Access key</label><input class="input mono" id="s3-key" name="accessKey" value="${esc(l.accessKey ?? "")}" autocomplete="off" spellcheck="false"></div>
        <div class="field"><label class="label" for="s3-secret">Secret key</label><input class="input mono" id="s3-secret" name="secret" type="password" autocomplete="new-password" placeholder="${keep(editing?.kind === "s3" && editing.hasSecret)}"></div>
      </div>
      <div class="form-bar import-connect"><span class="help">Stored encrypted and never shown again.</span><button class="btn btn-primary" type="submit">${icon("search")}<span>Connect and look</span></button></div>`;
  };

  /** The SMB tab when smbclient, the SMB add-on, isn't on this server: how to add it for the way Kofra was installed. */
  const addonHTML = (smb) => {
    const steps = smb.install === "docker"
      ? `<p>Run Kofra from the SMB add-on image instead. It's the same Kofra with Samba's <code>smbclient</code> added, so keep your volume and settings and change only the image:</p>
         <pre class="code">${esc(smb.image)}</pre>
         <p>To pin a version, as you would the main image, use <code>${esc(smb.image.replace(/:smb$/, ""))}:&lt;version&gt;-smb</code>.</p>`
      : smb.install === "deb"
        ? `<p>Install Samba's client on this server. Kofra finds it straight away, with no restart:</p><pre class="code">sudo apt install smbclient</pre>`
        : `<p>Install Samba's client on this server, then check again. Kofra finds it without a restart:</p>
           <pre class="code">sudo apt install smbclient      # Debian and Ubuntu
sudo dnf install samba-client   # Fedora and RHEL</pre>
           <p>If it's somewhere unusual, set <code>KOFRA_SMBCLIENT_COMMAND</code> to its full path.</p>`;
    return `
      <div class="import-off import-addon">${icon("puzzle")}<div><b>The SMB add-on isn't installed</b>
        <p>Kofra reads SMB shares with Samba's <code>smbclient</code>. It's an add-on, so the main install stays small; folders on this server and S3 buckets work without it.</p>
        ${steps}
        <button class="btn btn-secondary btn-sm" type="button" data-recheck>${icon("refresh-cw")}<span>Check again</span></button></div></div>`;
  };

  const smbForm = () => {
    const l = editing?.kind === "smb" ? editing.location : null;
    const smb = data.smb;
    if (!smb.available) return addonHTML(smb);
    const win = smb.via === "windows";
    return `
      <p class="help">${win
        ? "A Windows or NAS share. Kofra reads it as the account its Windows service runs as, so give that account read access to the share and nothing more."
        : "A Windows or NAS share, read with the SMB add-on. Use an account that can only read the share."}</p>
      <div class="field"><label class="label" for="smb-addr">Share and folder</label><input class="input mono" id="smb-addr" name="address" value="${esc(l ? smbAddress(l) : "")}" autocomplete="off" spellcheck="false" placeholder="\\\\nas.local\\installers\\Windows">
        <p class="help">The server, the share and, if you like, a folder in it.</p></div>
      ${win ? "" : `<div class="row3">
        <div class="field"><label class="label" for="smb-user">User name <span class="optional">(empty for guest)</span></label><input class="input mono" id="smb-user" name="username" value="${esc(l?.username ?? "")}" autocomplete="off" spellcheck="false"></div>
        <div class="field"><label class="label" for="smb-pass">Password</label><input class="input mono" id="smb-pass" name="secret" type="password" autocomplete="new-password" placeholder="${keep(editing?.kind === "smb" && editing.hasSecret)}"></div>
        <div class="field"><label class="label" for="smb-domain">Domain <span class="optional">(optional)</span></label><input class="input mono" id="smb-domain" name="domain" value="${esc(l?.domain ?? "")}" autocomplete="off" spellcheck="false" placeholder="CORP"></div>
      </div>`}
      <div class="form-bar import-connect"><span class="help">${win ? "Kofra only lists and reads." : "The password is stored encrypted and never shown again."}</span><button class="btn btn-primary" type="submit">${icon("search")}<span>Connect and look</span></button></div>`;
  };

  const pickHTML = () => `
    <form class="card panel" id="pick" novalidate>
      <div class="panel-head"><h2>Where are the installers?</h2><p>Nothing is imported until you've checked what Kofra found.</p></div>
      <div class="tabs page-tabs import-tabs" role="tablist" aria-label="Where to import from">${TABS.map(([k, l, ic]) =>
        `<button type="button" role="tab" id="tab-${k}" aria-selected="${k === tab}" aria-controls="pane" data-tab="${k}">${icon(ic, "icon-sm")}${l}</button>`).join("")}</div>
      <div id="pane" role="tabpanel" aria-labelledby="tab-${tab}">${tab === "local" ? localForm() : tab === "s3" ? s3Form() : smbForm()}</div>
      <div id="pick-msg" role="alert"></div>
      <details class="import-how" ${data.sources.length ? "" : "open"}><summary>How Kofra reads a folder</summary>
        <div class="import-how-body">${TREE}
          <ul><li>Files of the same app and version become one release, with a file for each platform and CPU.</li>
            <li>Versions already in the store, files imported before and files without a version are left out, with the reason.</li>
            <li>Kofra copies the files into its storage, so the folder can change later. It never changes the folder, bucket or share.</li>
            <li>Imported releases get the same checks as uploads, and go to the review queue unless you turn that off.</li></ul></div>
      </details>
    </form>`;

  const sourcesHTML = () => !data.sources.length ? "" : `
    <section class="card panel">
      <div class="panel-head"><h2>Where you've imported from</h2><p>A watched source is checked every ${data.watchMinutes} minutes, and new installers in it are imported the same way, as the admin who turned the watch on.</p></div>
      <div class="table-wrap"><table class="compact import-sources"><thead><tr><th>Source</th><th>Last import</th><th class="center">Watch</th><th class="center">Review</th><th></th></tr></thead><tbody>
      ${data.sources.map((s) => {
        const r = s.lastResult;
        const last = !r ? `<span class="text-muted">Not yet</span>`
          : `${r.error ? `<span class="import-bad">${esc(r.error)}</span>` : `${r.imported} imported${r.failed ? `, <span class="import-bad">${r.failed} failed</span>` : ""}`}<span class="where">${esc(timeAgo(r.at))}</span>`;
        const [ic] = KIND[s.kind] ?? KIND.local;
        return `<tr data-id="${esc(s.id)}">
          <td><div class="import-src">${icon(ic, "icon-sm")}<div>${sourceName(s)}</div></div></td>
          <td class="import-last">${last}</td>
          <td class="center" data-label="Watch"><label class="switch-row switch-compact"><input type="checkbox" data-set="watch" ${s.watch ? "checked" : ""} aria-label="Watch ${esc(s.path)}"><span></span></label></td>
          <td class="center" data-label="Review"><label class="switch-row switch-compact"><input type="checkbox" data-set="review" ${s.review ? "checked" : ""} aria-label="Send imports from ${esc(s.path)} to review"><span></span></label></td>
          <td class="right"><div class="row-actions">
            ${s.kind !== "local" ? `<button class="btn btn-ghost btn-sm" type="button" data-edit>Edit</button>` : ""}
            <button class="btn btn-ghost btn-sm" type="button" data-look>Look again</button>
            <button class="btn btn-ghost btn-sm btn-icon" type="button" data-remove title="Forget" aria-label="Forget ${esc(s.path)}">${icon("trash-2")}</button></div></td></tr>`;
      }).join("")}</tbody></table></div>
    </section>`;

  /** How a saved source is named: its folder, s3://bucket/folder with the endpoint, or its share address. */
  const sourceName = (s) => {
    const l = s.location ?? {};
    if (s.kind === "s3") return `<span class="mono">s3://${esc(l.bucket)}${l.prefix ? `/${esc(l.prefix)}` : ""}</span><span class="where">${esc(l.endpoint ? new URL(l.endpoint).host : `Amazon S3, ${l.region ?? "us-east-1"}`)}</span>`;
    if (s.kind === "smb") return `<span class="mono">${esc(smbAddress(l))}</span><span class="where">${esc(l.username ? `as ${l.domain ? `${l.domain}\\` : ""}${l.username}` : data.smb.via === "windows" ? "as Kofra's service account" : "as guest")}</span>`;
    return `<span class="mono">${esc(s.path)}</span><span class="where">Folder on this server</span>`;
  };

  /** One release's files as the store shows them elsewhere: platform icons and a count, then the names. */
  const filesCell = (r) => {
    const size = r.files.reduce((n, f) => n + f.size, 0);
    const oses = [...new Set(r.files.map((f) => f.os))];
    return `<div class="import-files" title="${esc(r.files.map((f) => `${f.name} (${platformLabel(f)}, ${bytes(f.size)})`).join("\n"))}">
      <span class="file-icons">${oses.map((os) => icon((OS[os] ?? OS.any).icon, "icon-sm")).join("")}<span>${plural(r.files.length, "file")} · ${bytes(size)}</span></span>
      <span class="import-names">${r.files.map((f) => `<span class="mono">${esc(f.name)}</span>`).join("")}</span></div>`;
  };

  const planHTML = () => {
    if (!plan) return "";
    const t = plan.totals;
    const leftOut = plan.skipped.length + plan.apps.reduce((n, a) => n + a.releases.filter((r) => r.action === "skip").length, 0);
    const rows = plan.apps.flatMap((a) => a.releases.map((r) => {
      const skip = r.action !== "import";
      return `
      <tr class="${skip ? "is-skipped" : ""}">
        <td class="check">${skip ? "" : `<input class="checkbox" type="checkbox" data-key="${esc(r.key)}" checked aria-label="Import ${esc(a.name)} ${esc(r.version)}">`}</td>
        <td><div class="cell-app">${appTile({ name: a.name, slug: a.slug, type: a.type }, "sm")}<div><b>${esc(a.name)}</b><span>${a.exists ? "In the store" : "New app"}${a.category ? ` · ${esc(a.category)}` : ""}</span></div></div></td>
        <td class="nowrap"><span class="ver">${esc(r.version)}</span></td>
        <td class="import-files-cell">${filesCell(r)}</td>
        <td class="import-result">${skip ? `<span class="badge badge-dot">Left out</span><span class="import-reason" title="${esc(r.reason)}">${esc(r.reason)}</span>` : `<span class="badge badge-dot badge-success">Ready</span>`}</td>
      </tr>`;
    })).join("");
    const what = from?.sourceId ? "this source" : "this folder";
    return `
    <section class="card panel" id="plan">
      <div class="panel-head"><h2>What Kofra found</h2><p class="mono">${esc(plan.path)}</p></div>
      <dl class="stat-strip import-stats">
        <div><dt>Apps</dt><dd>${t.apps}</dd><span>${t.newApps} new</span></div>
        <div><dt>Versions</dt><dd>${t.releases}</dd><span>to import</span></div>
        <div><dt>Files</dt><dd>${t.files}</dd><span>${bytes(t.bytes)}</span></div>
        <div><dt>Left out</dt><dd>${leftOut}</dd><span>with the reason</span></div>
      </dl>
      ${plan.truncated ? `<p class="alert alert-warning">${icon("triangle-alert")}<span>There are more than 10,000 files, so only the first 10,000 were read. Import a folder inside it instead.</span></p>` : ""}
      ${plan.apps.length ? `<div class="table-wrap"><table class="compact import-plan"><thead><tr><th class="check">${t.releases ? `<input class="checkbox" type="checkbox" id="all" checked aria-label="Import everything">` : ""}</th><th>App</th><th>Version</th><th>Files</th><th>Status</th></tr></thead><tbody>${rows}</tbody></table></div>`
        : `<div class="empty import-empty">${icon("folder")}<p><b>No installers with a version found</b>Kofra needs a version in each file's name or in a folder named after it, such as <code>tool-1.2.0.msi</code> or <code>1.2.0/setup.exe</code>.</p></div>`}
      ${plan.skipped.length ? `<details class="import-skipped" ${plan.apps.length ? "" : "open"}><summary>${plural(plan.skipped.length, "other file")} left out</summary>
        <ul>${plan.skipped.map((s) => `<li><span class="mono">${esc(s.path)}</span><span class="text-muted">${esc(s.reason)}</span></li>`).join("")}</ul></details>` : ""}
      ${t.releases ? `
      <div class="import-options">
        <label class="switch-row"><input type="checkbox" id="review" checked><span><b>Send to the review queue</b><span class="help">Reviewers check each release before people can install it, and someone other than you has to approve it. If you're the only reviewer, turn this off to publish them straight away.</span></span></label>
        <label class="switch-row"><input type="checkbox" id="watch"><span><b>Watch ${what}</b><span class="help">Every ${data.watchMinutes} minutes, new installers in it are imported the same way.</span></span></label>
      </div>
      <div class="form-bar"><span class="help" id="count"></span><button class="btn btn-primary" type="button" id="go">${icon("download")}<span>Import</span></button></div>` : ""}
    </section>`;
  };

  view.innerHTML = `
    <div class="page-head"><div><h1>Import from a folder</h1>
      <p>Bring a folder of installers into the store, from this server, an S3 bucket or a share on your NAS. Kofra reads the folder and file names to work out each app and version, shows you what it found, and imports only what you pick.</p></div></div>
    <div class="import-page" id="main"></div>`;

  const draw = () => {
    view.querySelector("#main").innerHTML = `${pickHTML()}<div id="run"></div>${planHTML()}${sourcesHTML()}`;
    count();
  };

  const chosen = () => [...view.querySelectorAll("[data-key]")].filter((c) => c.checked).map((c) => c.dataset.key);
  const count = () => {
    const go = view.querySelector("#go");
    if (!go) return;
    const n = chosen().length;
    const all = view.querySelector("#all");
    const boxes = view.querySelectorAll("[data-key]");
    if (all) { all.checked = n === boxes.length; all.indeterminate = n > 0 && n < boxes.length; }
    go.disabled = !n;
    go.querySelector("span").textContent = n ? `Import ${plural(n, "version")}` : "Import";
    view.querySelector("#count").textContent = n ? "Files are copied into Kofra's storage." : "Tick at least one version.";
  };

  const fail = (err) => {
    view.querySelector("#pick-msg").innerHTML = `<p class="alert alert-danger">${icon("circle-x")}<span>${esc(err.message)}</span></p>`;
  };
  const busy = (on) => {
    const b = view.querySelector("#pick [type=submit]");
    if (!b) return;
    b.disabled = on;
    b.classList.toggle("is-loading", on);
  };

  const look = async (which) => {
    view.querySelector("#pick-msg").innerHTML = "";
    busy(true);
    try {
      plan = await api("/api/v1/imports/preview", { method: "POST", body: which });
      from = which;
      draw();
      view.querySelector("#plan")?.scrollIntoView({ block: "start", behavior: "smooth" });
    } catch (err) { fail(err); busy(false); }
  };

  /** Saves an S3 or SMB connection (checking it works), then looks in it. */
  const connect = async (form) => {
    const v = (n) => form.querySelector(`[name="${n}"]`)?.value.trim() ?? "";
    let body;
    if (tab === "s3") {
      body = { kind: "s3", location: { bucket: v("bucket"), prefix: v("prefix"), region: v("region"), endpoint: v("endpoint") || undefined, accessKey: v("accessKey") }, secret: form.querySelector('[name="secret"]')?.value || undefined };
    } else {
      const a = parseSmb(v("address"));
      if (!a) return fail(new Error("Enter the share like \\\\nas.local\\installers, with the server and the share's name."));
      body = { kind: "smb", location: { ...a, username: v("username"), domain: v("domain") }, secret: form.querySelector('[name="secret"]')?.value || undefined };
    }
    view.querySelector("#pick-msg").innerHTML = "";
    busy(true);
    try {
      const saved = await api("/api/v1/imports/sources", { method: "POST", body });
      editing = null;
      data = await api("/api/v1/imports");
      await look({ sourceId: saved.id });
    } catch (err) { fail(err); busy(false); }
  };

  const follow = async (id) => {
    for (;;) {
      const box = view.querySelector("#run");
      if (!box) return;
      let r;
      try { r = await api(`/api/v1/imports/runs/${id}`); } catch { return; }
      const pct = r.total ? Math.round((r.done / r.total) * 100) : 0;
      if (r.status === "running") {
        box.innerHTML = `<section class="card panel"><div class="panel-head"><h2>Importing ${Math.min(r.done + 1, r.total)} of ${r.total}</h2><p>${esc(r.current ?? "")}</p></div>
          <div class="progress" role="progressbar" aria-label="Import progress" aria-valuenow="${pct}" aria-valuemin="0" aria-valuemax="100"><span style="width:${pct}%"></span></div></section>`;
        await new Promise((ok) => setTimeout(ok, 1000));
        continue;
      }
      const { imported, skipped, failed } = r.result;
      const review = imported.filter((x) => x.state === "in_review").length;
      const notes = [...failed.map((x) => `<li><span class="badge badge-danger">Failed</span><span class="mono">${esc(x.key)}</span><span class="text-muted">${esc(x.reason)}</span></li>`),
        ...skipped.map((x) => `<li><span class="badge">Skipped</span><span class="mono">${esc(x.key)}</span><span class="text-muted">${esc(x.reason)}</span></li>`)].join("");
      const done = `<section class="card panel import-done">
        <div class="panel-head"><h2>${failed.length ? "Import finished with problems" : "Import finished"}</h2>
          <p>${plural(imported.length, "version")} imported${review ? `, ${review} waiting for review` : ""}${skipped.length ? `, ${skipped.length} skipped` : ""}${failed.length ? `, ${failed.length} failed` : ""}.</p></div>
        ${notes ? `<ul class="import-notes">${notes}</ul>` : ""}
        <div class="import-done-actions">${review ? `<a class="btn btn-secondary btn-sm" href="${url("/console/review")}" data-link>${icon("clipboard-check")}<span>Open the review queue</span></a>` : ""}
          <a class="btn btn-ghost btn-sm" href="${url("/console/apps")}" data-link>${icon("package")}<span>See the apps</span></a></div>
      </section>`;
      plan = null;
      data = await api("/api/v1/imports");
      draw();
      view.querySelector("#run").innerHTML = done;
      return;
    }
  };

  draw();
  if (data.running) follow(data.running.id);

  view.addEventListener("submit", (e) => {
    if (e.target.id !== "pick") return;
    e.preventDefault();
    if (tab === "local") { const path = e.target.querySelector("#path")?.value.trim(); if (path) look({ path }); }
    else connect(e.target);
  });
  view.addEventListener("change", async (e) => {
    if (e.target.id === "all") { view.querySelectorAll("[data-key]").forEach((c) => (c.checked = e.target.checked)); count(); return; }
    if (e.target.dataset.key) { count(); return; }
    const set = e.target.dataset.set;
    if (!set) return;
    const id = e.target.closest("tr").dataset.id;
    try {
      await api(`/api/v1/imports/sources/${id}`, { method: "PATCH", body: { [set]: e.target.checked } });
      toast(set === "watch" ? (e.target.checked ? "Watching it for new installers" : "Stopped watching it") : (e.target.checked ? "Imports from it go to review" : "Imports from it publish straight away"));
    } catch (err) { e.target.checked = !e.target.checked; toast(err.message, "error"); }
  });
  view.addEventListener("click", async (e) => {
    const t = e.target.closest("[data-tab]");
    if (t) {
      tab = t.dataset.tab;
      view.querySelectorAll("[data-tab]").forEach((b) => b.setAttribute("aria-selected", String(b === t)));
      const pane = view.querySelector("#pane");
      pane.setAttribute("aria-labelledby", `tab-${tab}`);
      pane.innerHTML = tab === "local" ? localForm() : tab === "s3" ? s3Form() : smbForm();
      view.querySelector("#pick-msg").innerHTML = "";
      return;
    }
    if (e.target.closest("[data-recheck]")) {
      data = await api("/api/v1/imports");
      view.querySelector("#pane").innerHTML = smbForm();
      if (!data.smb.available) toast("smbclient still isn't there", "error");
      return;
    }
    const row = e.target.closest("tr[data-id]");
    const src = row && data.sources.find((s) => s.id === row.dataset.id);
    if (src && e.target.closest("[data-look]")) {
      if (src.kind === "local") look({ path: src.path }); else look({ sourceId: src.id });
      return;
    }
    if (src && e.target.closest("[data-edit]")) {
      editing = src;
      tab = src.kind;
      plan = null;
      draw();
      view.querySelector("#pick").scrollIntoView({ block: "start", behavior: "smooth" });
      return;
    }
    if (src && e.target.closest("[data-remove]")) {
      await api(`/api/v1/imports/sources/${src.id}`, { method: "DELETE" });
      data = await api("/api/v1/imports");
      draw();
      toast("Forgotten. The apps imported from it stay in the store.");
      return;
    }
    const go = e.target.closest("#go");
    if (go) {
      go.disabled = true;
      try {
        const { run } = await api("/api/v1/imports/run", { method: "POST", body: { ...from, releases: chosen(), review: view.querySelector("#review").checked, watch: view.querySelector("#watch").checked } });
        view.querySelector("#plan").remove();
        follow(run);
      } catch (err) { go.disabled = false; toast(err.message, "error"); }
    }
  });
}
