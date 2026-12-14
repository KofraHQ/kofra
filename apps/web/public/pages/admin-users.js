import { ApiError, api, esc, icon, initials, timeAgo, toast } from "/assets/ui.js";

const ROLES = { admin: "Admin", publisher: "Publisher", member: "Member" };

export async function render(view, ctx) {
  ctx.setTitle("People");
  ctx.setCrumbs([["Admin"], ["People"]]);
  const [{ items }, settings] = await Promise.all([api("/api/v1/users"), api("/api/v1/store/settings")]);
  view.innerHTML = `
    <div class="page-head"><div><h1>People</h1>
      <p>${settings.ldapEnabled ? "Directory (LDAP) accounts are added automatically the first time they sign in. Their role follows your group mapping." : "Add local accounts here, or connect your directory (LDAP / Active Directory) so people sign in with their company account."}</p></div>
      <button class="btn btn-primary" type="button" data-action="add">${icon("plus")}<span>Add person</span></button></div>
    <div class="card"><div class="toolbar"><label class="input-icon"><span class="sr-only">Filter</span>${icon("search", "icon-sm")}<input class="input" id="filter" type="search" placeholder="Filter by name or email"></label>
      <span class="meta">${items.length} people</span></div>
      <div class="table-wrap"><table><thead><tr><th>Person</th><th>Role</th><th class="col-signin">Sign-in</th><th class="col-updated">Last active</th><th>Status</th><th></th></tr></thead>
      <tbody id="rows">${items.map((u) => row(u, ctx.user.id)).join("")}</tbody></table></div></div>
    <dialog class="modal" id="add-dialog"><form id="add-form" novalidate>
      <h2>Add person</h2><p class="text-muted">They sign in with this email and password. Share the password with them securely.</p>
      <div class="field"><label class="label" for="a-name">Name</label><input class="input" id="a-name" name="name" maxlength="80"></div>
      <div class="field"><label class="label" for="a-email">Email</label><input class="input" id="a-email" name="email" type="email" required></div>
      <div class="field"><label class="label" for="a-pw">Temporary password</label><input class="input mono" id="a-pw" name="password" minlength="12" required><p class="help">At least 12 characters.</p></div>
      <div class="field"><label class="label" for="a-role">Role</label><select class="select" id="a-role" name="role">
        <option value="member">Member — browse, download and review</option><option value="publisher">Publisher — also publish apps</option><option value="admin">Admin — everything, including settings</option></select></div>
      <div id="add-msg" role="alert"></div>
      <div class="form-actions"><button class="btn btn-ghost" type="button" data-action="cancel">Cancel</button><button class="btn btn-primary" type="submit">Add person</button></div>
    </form></dialog>`;
  const dialog = view.querySelector("#add-dialog");
  const form = view.querySelector("#add-form");

  view.addEventListener("click", (e) => {
    const act = e.target.closest("[data-action]")?.dataset.action;
    if (act === "add") {
      form.reset();
      form.password.value = Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => "abcdefghjkmnpqrstuvwxyz23456789"[b % 31]).join("").replace(/(.{4})/g, "$1-").slice(0, 14);
      dialog.showModal();
    }
    if (act === "cancel") dialog.close();
  });
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const bad = [...form.querySelectorAll("input")].find((i) => !i.checkValidity());
    const msg = view.querySelector("#add-msg");
    if (bad) { bad.focus(); msg.innerHTML = `<div class="alert alert-danger">${icon("triangle-alert")}<span>${esc(bad.validationMessage)}</span></div>`; return; }
    try {
      await api("/api/v1/users", { method: "POST", body: Object.fromEntries(new FormData(form)) });
      dialog.close();
      toast("Person added");
      ctx.navigate("/admin/users", { replace: true });
    } catch (err) {
      msg.innerHTML = `<div class="alert alert-danger">${icon("triangle-alert")}<span>${esc(err instanceof ApiError ? err.message : "Couldn't add")}</span></div>`;
    }
  });

  view.querySelector("#rows").addEventListener("change", async (e) => {
    const sel = e.target.closest("select[data-role]");
    if (!sel) return;
    try {
      await api(`/api/v1/users/${sel.dataset.role}`, { method: "PATCH", body: { role: sel.value } });
      toast("Role updated");
    } catch (err) { toast(err.message, "error"); }
  });
  view.querySelector("#rows").addEventListener("click", async (e) => {
    const b = e.target.closest("[data-status]");
    if (!b) return;
    const [id, status] = b.dataset.status.split(":");
    try {
      await api(`/api/v1/users/${id}`, { method: "PATCH", body: { status } });
      toast(status === "disabled" ? "Access removed" : "Access restored");
      ctx.navigate("/admin/users", { replace: true });
    } catch (err) { toast(err.message, "error"); }
  });
  view.querySelector("#filter").addEventListener("input", (e) => {
    const q = e.target.value.toLowerCase();
    view.querySelectorAll("#rows tr").forEach((tr) => { tr.hidden = !tr.textContent.toLowerCase().includes(q); });
  });
}

function row(u, me) {
  const self = u.id === me;
  return `<tr>
    <td><div class="person"><span class="avatar">${esc(initials(u.name || u.email))}</span><div class="person-text"><span class="name-line"><b>${esc(u.name || u.email.split("@")[0])}</b>${self ? `<span class="badge">You</span>` : ""}</span><span class="email">${esc(u.email)}</span></div></div></td>
    <td><select class="select select-sm" data-role="${u.id}" ${self ? "disabled" : ""} aria-label="Role for ${esc(u.email)}">${Object.entries(ROLES).map(([k, v]) => `<option value="${k}" ${k === u.role ? "selected" : ""}>${v}</option>`).join("")}</select></td>
    <td class="col-signin"><span class="badge">${u.authSource === "ldap" ? `${icon("users")}Directory` : `${icon("key-round")}Password`}</span></td>
    <td class="col-updated text-muted">${u.lastLoginAt ? esc(timeAgo(u.lastLoginAt)) : "Never"}</td>
    <td>${u.status === "active" ? `<span class="badge badge-dot badge-success">Active</span>` : `<span class="badge badge-dot">Disabled</span>`}</td>
    <td class="right">${self ? "" : u.status === "active"
      ? `<button class="btn btn-ghost btn-sm" type="button" data-status="${u.id}:disabled">Remove access</button>`
      : `<button class="btn btn-ghost btn-sm" type="button" data-status="${u.id}:active">Restore</button>`}</td>
  </tr>`;
}
