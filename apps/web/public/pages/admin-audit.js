import { api, emptyState, esc, icon, timeAgo, url } from "/assets/ui.js";

/**
 * Console › Audit log: sign-ins and changes made in the store, newest first. Filters run on the server, so
 * "Load more" and the CSV export both use the same filters as the list on screen.
 */

// Readable names for the actions the server records. Anything not listed shows its raw action name.
const LABELS = {
  "auth.sign_in": "Signed in",
  "auth.sign_in_failed": "Sign-in failed",
  "auth.sign_out": "Signed out",
  "auth.device": "Approved a device sign-in",
  "account.password": "Changed their password",
  "account.password_reset": "Reset their password",
  "token.create": "Created an access token",
  "token.revoke": "Revoked an access token",
  "user.create": "Added a person",
  "user.update": "Changed a person",
  "team.create": "Created a team",
  "team.update": "Changed a team",
  "team.delete": "Deleted a team",
  "team.member_add": "Added a team member",
  "team.member_remove": "Removed a team member",
  "app.create": "Created an app",
  "app.update": "Changed an app",
  "app.archive": "Archived an app",
  "release.create": "Published a release",
  "release.withdraw": "Withdrew a release",
  "store.settings": "Changed store settings",
  "settings.server": "Changed server settings",
  "server.restart": "Restarted the server",
  "audit.export": "Exported the audit log",
};

const label = (action) => LABELS[action] ?? action;
const group = (action) => action.split(".")[0];

function detailText(details) {
  const entries = Object.entries(details ?? {});
  if (!entries.length) return "";
  return entries.map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(", ") : typeof v === "object" && v !== null ? JSON.stringify(v) : v}`).join(" · ");
}

export async function render(view, ctx) {
  ctx.setTitle("Audit log");
  ctx.setCrumbs([["Admin"], ["Audit log"]]);
  const { items: actions } = await api("/api/v1/audit/actions");
  const groups = [...new Set(actions.map((a) => group(a.action)))];
  view.innerHTML = `
    <div class="page-head">
      <div><h1>Audit log</h1><p>Sign-ins and changes made in ${esc(ctx.store.name)}, newest first. Passwords and secret settings are never recorded.</p></div>
      <a class="btn btn-secondary" id="export" href="${url("/api/v1/audit.csv")}" download>${icon("download")}<span>Export CSV</span></a>
    </div>
    <div class="card">
      <div class="toolbar">
        <label class="input-icon"><span class="sr-only">Search targets and details</span>${icon("search", "icon-sm")}<input class="input" id="q" type="search" placeholder="Search targets and details…" autocomplete="off"></label>
        <label><span class="sr-only">Action</span><select class="select" id="action">
          <option value="">All actions</option>
          ${groups.map((g) => `<optgroup label="${esc(g)}"><option value="${esc(g)}.">All ${esc(g)} actions</option>${actions.filter((a) => group(a.action) === g).map((a) => `<option value="${esc(a.action)}">${esc(label(a.action))} (${a.count})</option>`).join("")}</optgroup>`).join("")}
        </select></label>
        <label><span class="sr-only">Person</span><input class="input" id="actor" type="search" placeholder="Person" autocomplete="off" style="width:160px"></label>
        <label><span class="sr-only">From</span><input class="input" id="from" type="date" title="From"></label>
        <label><span class="sr-only">To</span><input class="input" id="to" type="date" title="To"></label>
      </div>
      <div id="list"></div>
    </div>`;

  const $ = (s) => view.querySelector(s);
  const list = $("#list");
  let rows = [];
  let next = null;
  let seq = 0;

  const query = (extra = {}) => {
    const p = new URLSearchParams();
    for (const k of ["q", "action", "actor", "from", "to"]) { const v = $(`#${k}`).value.trim(); if (v) p.set(k, v); }
    for (const [k, v] of Object.entries(extra)) p.set(k, String(v));
    return p.toString();
  };

  const row = (e) => `<tr>
    <td class="text-muted" title="${esc(new Date(e.at).toLocaleString())}">${esc(timeAgo(e.at))}</td>
    <td>${e.actor ? `<b>${esc(e.actor.name || e.actor.email)}</b>${e.actor.name ? `<br><span class="text-muted">${esc(e.actor.email)}</span>` : ""}` : `<span class="text-muted">System</span>`}</td>
    <td>${e.action === "auth.sign_in_failed" ? `<span class="badge badge-dot badge-warning">${esc(label(e.action))}</span>` : esc(label(e.action))}<br><span class="text-muted mono">${esc(e.action)}</span></td>
    <td>${e.target ? esc(e.target) : `<span class="text-muted">None</span>`}</td>
    <td class="text-muted">${esc(detailText(e.details))}<br><span class="badge">${esc(e.source)}</span></td>
  </tr>`;

  const draw = () => {
    if (!rows.length) {
      list.innerHTML = emptyState("history", "Nothing recorded", query() ? "No events match these filters." : "Sign-ins and changes appear here as people use the store.");
      return;
    }
    list.innerHTML = `<div class="table-wrap"><table>
      <thead><tr><th>When</th><th>Person</th><th>Action</th><th>Target</th><th>Details</th></tr></thead>
      <tbody>${rows.map(row).join("")}</tbody></table></div>
      ${next ? `<div class="toolbar" style="border-bottom:0;justify-content:center"><button class="btn btn-secondary btn-sm" id="more">Load more</button></div>` : ""}`;
    $("#more")?.addEventListener("click", load.bind(null, true));
  };

  async function load(more = false) {
    const mine = ++seq;
    const res = await api(`/api/v1/audit?${query(more && next ? { before: next } : {})}`);
    if (mine !== seq) return; // a newer filter change won
    rows = more ? rows.concat(res.items) : res.items;
    next = res.next;
    $("#export").href = `${url("/api/v1/audit.csv")}${query() ? `?${query()}` : ""}`;
    draw();
  }

  let timer;
  const later = () => { clearTimeout(timer); timer = setTimeout(() => load(), 250); };
  for (const id of ["q", "actor"]) $(`#${id}`).addEventListener("input", later);
  for (const id of ["action", "from", "to"]) $(`#${id}`).addEventListener("change", () => load());
  await load();
}
