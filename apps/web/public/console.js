import { esc, icon } from "/assets/ui.js";

/*
 * The settings console: the important server settings in one readable screen.
 * Used by the first-run page (/setup/server, with the setup token) and by Admin → Server.
 */

const SOURCE = { env: "Environment variable", console: "Saved here", file: "Settings file", default: "Default" };
const SECTION_ICON = { server: "globe", database: "box", storage: "archive", oidc: "key-round", ldap: "users" };
const TESTS = { database: "database", storage: "s3", oidc: "oidc", ldap: "ldap" };

export async function renderConsole(root, { token } = {}) {
  const call = async (path, { method = "GET", body } = {}) => {
    const headers = {};
    if (token) headers["x-setup-token"] = token;
    if (body !== undefined) headers["content-type"] = "application/json";
    const res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const text = await res.text();
    const data = text ? (() => { try { return JSON.parse(text); } catch { return text; } })() : null;
    if (!res.ok) { const e = new Error(data?.title ?? `Request failed (${res.status})`); e.status = res.status; e.body = data; throw e; }
    return data;
  };

  let snap;
  try {
    snap = await call("/api/v1/server-settings");
  } catch (e) {
    root.innerHTML = `<div class="card panel"><p role="alert">${esc(e.status === 401 ? "The setup token is missing or wrong. Open the link printed in the server log." : e.message)}</p></div>`;
    return;
  }

  const initial = () => Object.fromEntries(snap.fields.map((f) => [f.key, f.kind === "secret" ? "" : f.value]));
  let base = initial();
  const cleared = new Set();
  const reset = new Set();
  let errors = {};

  const fieldHTML = (f) => {
    const id = `f-${f.key}`;
    const locked = f.locked;
    const err = errors[f.key];
    let control;
    if (f.kind === "bool") {
      const cur = f.value === "" ? "" : /^(1|true|yes|on)$/i.test(f.value) ? "true" : "false";
      control = `<select class="input" id="${id}" name="${f.key}" ${locked ? "disabled" : ""}>
        <option value="" ${cur === "" ? "selected" : ""}>${f.default ? `Default (${/^(1|true)$/i.test(f.default) ? "on" : "off"})` : "Default"}</option>
        <option value="true" ${cur === "true" ? "selected" : ""}>On</option><option value="false" ${cur === "false" ? "selected" : ""}>Off</option></select>`;
    } else if (f.kind === "select") {
      control = `<select class="input" id="${id}" name="${f.key}" ${locked ? "disabled" : ""}>${f.options.map((o) => `<option ${o === (f.value || f.default) ? "selected" : ""}>${o}</option>`).join("")}</select>`;
    } else if (f.kind === "secret") {
      control = `<input class="input mono" id="${id}" name="${f.key}" type="password" autocomplete="new-password" spellcheck="false" ${locked ? "disabled" : ""}
        placeholder="${f.isSet ? "Saved. Leave empty to keep it." : (f.placeholder ?? "")}">`;
    } else {
      control = `<input class="input ${f.kind === "number" || f.kind === "url" ? "mono" : ""}" id="${id}" name="${f.key}" type="${f.kind === "number" ? "number" : "text"}" spellcheck="false" autocomplete="off"
        value="${esc(f.value)}" placeholder="${esc(f.placeholder ?? f.default ?? "")}" ${locked ? "disabled" : ""}>`;
    }
    const source = f.readOnly ? `<span class="badge">Read only</span>` : f.source === "env" ? `<span class="badge badge-info" title="Change it where the server is started">${SOURCE.env}</span>` : f.source === "console" ? `<span class="badge badge-brand">${SOURCE.console}</span>` : f.source === "file" ? `<span class="badge">${SOURCE.file}</span>` : "";
    const clear = f.kind === "secret" && f.isSet && !locked ? `<button type="button" class="btn btn-ghost btn-sm" data-clear="${f.key}">Remove saved value</button>` : "";
    const back = f.source === "console" && !locked ? `<button type="button" class="btn btn-ghost btn-sm" data-reset="${f.key}">Remove my change</button>` : "";
    return `<div class="field" data-field="${f.key}">
      <div class="field-head"><label class="label" for="${id}">${esc(f.label)}</label>${source}</div>
      ${control}
      ${err ? `<p class="field-error">${icon("circle-x")}<span>${esc(err)}</span></p>` : ""}
      ${f.help ? `<p class="help">${esc(f.help)}</p>` : ""}
      ${clear || back ? `<div class="field-tools">${clear}${back}</div>` : ""}
      <code class="env-name">${f.key}</code>
    </div>`;
  };

  const status = (g) => {
    const get = (k) => snap.fields.find((f) => f.key === k);
    const on = { database: get("DATABASE_URL")?.isSet, storage: get("KOFRA_S3_BUCKET")?.isSet, oidc: get("KOFRA_OIDC_ISSUER")?.isSet, ldap: get("KOFRA_LDAP_URL")?.isSet }[g];
    if (g === "server") return get("KOFRA_PUBLIC_URL").isSet ? `<span class="badge badge-dot badge-success">Address set</span>` : `<span class="badge badge-dot badge-warning">Address not set</span>`;
    if (g === "database") return `<span class="badge badge-dot ${on ? "badge-success" : ""}">${on ? "External PostgreSQL" : "Built-in"}</span>`;
    if (g === "storage") return `<span class="badge badge-dot ${on ? "badge-success" : ""}">${on ? "S3 bucket" : "This server's disk"}</span>`;
    return `<span class="badge badge-dot ${on ? "badge-success" : ""}">${on ? "On" : "Off"}</span>`;
  };

  function draw() {
    const emailCard = snap.setupRequired
      ? `<section class="card panel" id="sec-email"><div class="panel-head"><h2>${icon("mail")}Email</h2><span class="badge">After setup</span></div>
          <p class="panel-blurb">Email (for password resets and alerts) is stored with the store itself, so you set it up under <b>Admin → Settings → Email</b> once the store exists.</p></section>`
      : `<section class="card panel" id="sec-email"><div class="panel-head"><h2>${icon("mail")}Email</h2><span class="badge badge-dot" id="email-status">Checking…</span></div>
          <p class="panel-blurb">Password reset emails, access requests and alerts are sent through your own mail server.</p>
          <a class="btn btn-secondary btn-sm" href="/admin/settings#smtp" data-link>Open email settings</a></section>`;
    root.innerHTML = `
      <div class="console">
        <nav class="console-nav" aria-label="Settings sections">
          ${snap.groups.map((g) => `<a href="#sec-${g.id}" data-nav="${g.id}">${icon(SECTION_ICON[g.id] ?? "settings")}<span>${esc(g.title.replace(/ \(.*\)/, ""))}</span></a>`).join("")}
          <a href="#sec-email" data-nav="email">${icon("mail")}<span>Email</span></a>
        </nav>
        <form class="console-body" id="console-form" novalidate>
          <div id="restart-banner"></div>
          ${snap.groups.map((g) => `
          <section class="card panel" id="sec-${g.id}">
            <div class="panel-head"><h2>${icon(SECTION_ICON[g.id] ?? "settings")}${esc(g.title)}</h2>${status(g.id)}</div>
            <p class="panel-blurb">${esc(g.blurb)}</p>
            <div class="grid-fields">${snap.fields.filter((f) => f.group === g.id).map(fieldHTML).join("")}</div>
            ${TESTS[g.id] ? `<div class="test-row"><button type="button" class="btn btn-secondary btn-sm" data-test="${TESTS[g.id]}">Test ${g.id === "oidc" ? "provider" : g.id === "ldap" ? "directory" : g.id === "storage" ? "bucket" : "connection"}</button><span class="test-result" id="test-${TESTS[g.id]}" role="status"></span></div>` : ""}
          </section>`).join("")}
          ${emailCard}
          <div class="save-bar" id="save-bar" hidden>
            <span id="dirty-text"></span>
            <button type="button" class="btn btn-ghost" id="discard">Discard</button>
            <button type="submit" class="btn btn-primary" id="save">Save changes</button>
          </div>
        </form>
      </div>`;
    banner();
    if (!snap.setupRequired) emailStatus();
    wire();
  }

  async function emailStatus() {
    try {
      const smtp = await call("/api/v1/admin/smtp");
      const el = document.getElementById("email-status");
      if (el) { el.textContent = smtp ? "On" : "Off"; el.classList.toggle("badge-success", !!smtp); }
    } catch { const el = document.getElementById("email-status"); if (el) el.textContent = "Unknown"; }
  }

  function banner() {
    const el = document.getElementById("restart-banner");
    if (!el) return;
    if (!snap.pendingRestart) { el.innerHTML = ""; return; }
    const pending = snap.fields.filter((f) => f.pending).map((f) => f.label);
    el.innerHTML = `<div class="callout callout-warning" role="status">
      ${icon("triangle-alert")}<div><b>Saved. Restart Kofra to apply the changes.</b>
      <p>Waiting for a restart: ${esc(pending.slice(0, 6).join(", "))}${pending.length > 6 ? `, and ${pending.length - 6} more` : ""}.</p>
      ${snap.canRestart
        ? `<button type="button" class="btn btn-primary btn-sm" id="restart">Restart now</button> <span class="help" id="restart-note">The page comes back by itself in a few seconds.</span>`
        : `<p class="help">This install isn't run by a service that brings it back, so restart it yourself, for example <code>systemctl restart kofra</code>, or stop and start <code>kofra serve</code>.</p>`}
      </div></div>`;
    document.getElementById("restart")?.addEventListener("click", restart);
  }

  async function restart() {
    const btn = document.getElementById("restart");
    btn.disabled = true;
    try { await call("/api/v1/server-settings/restart", { method: "POST", body: {} }); } catch (e) { document.getElementById("restart-note").textContent = e.body?.detail ?? e.message; btn.disabled = false; return; }
    document.getElementById("restart-note").textContent = "Restarting…";
    const started = Date.now();
    await new Promise((r) => setTimeout(r, 2500));
    for (;;) {
      try { const r = await fetch("/healthz", { cache: "no-store" }); if (r.ok) break; } catch { /* still down */ }
      if (Date.now() - started > 90_000) { document.getElementById("restart-note").textContent = "It's taking longer than expected. Check the server's log."; return; }
      await new Promise((r) => setTimeout(r, 1500));
    }
    snap = await call("/api/v1/server-settings").catch(() => snap);
    draw();
    const el = document.getElementById("restart-banner");
    if (el) el.innerHTML = `<div class="callout callout-success" role="status">${icon("circle-check")}<div><b>Kofra restarted and is running with the new settings.</b></div></div>`;
  }

  const form = () => document.getElementById("console-form");
  const current = () => {
    const out = {};
    for (const f of snap.fields) {
      if (f.locked) continue;
      const el = form().elements[f.key];
      if (el) out[f.key] = el.value;
    }
    return out;
  };
  function changes() {
    const now = current();
    const values = {};
    for (const [k, v] of Object.entries(now)) {
      const f = snap.fields.find((x) => x.key === k);
      if (f.kind === "secret" ? v !== "" : v !== base[k]) if (!reset.has(k) && !cleared.has(k)) values[k] = v;
    }
    return { values, reset: [...reset], clear: [...cleared] };
  }
  function dirty() {
    const c = changes();
    const n = Object.keys(c.values).length + c.reset.length + c.clear.length;
    const bar = document.getElementById("save-bar");
    bar.hidden = n === 0;
    document.getElementById("dirty-text").textContent = `${n} unsaved change${n === 1 ? "" : "s"}`;
  }

  function wire() {
    form().addEventListener("input", dirty);
    form().addEventListener("change", dirty);
    form().addEventListener("click", (e) => {
      const c = e.target.closest("[data-clear]"), r = e.target.closest("[data-reset]");
      if (c) { cleared.add(c.dataset.clear); c.replaceWith(Object.assign(document.createElement("span"), { className: "help", textContent: "Will be removed when you save." })); dirty(); }
      if (r) { reset.add(r.dataset.reset); r.replaceWith(Object.assign(document.createElement("span"), { className: "help", textContent: "Goes back to the default when you save." })); dirty(); }
      const t = e.target.closest("[data-test]");
      if (t) runTest(t);
    });
    document.getElementById("discard").addEventListener("click", () => { cleared.clear(); reset.clear(); errors = {}; draw(); });
    form().addEventListener("submit", save);
    for (const a of document.querySelectorAll("[data-nav]")) a.addEventListener("click", (e) => { e.preventDefault(); document.getElementById(a.getAttribute("href").slice(1))?.scrollIntoView({ behavior: "smooth", block: "start" }); });
  }

  async function runTest(btn) {
    const out = document.getElementById(`test-${btn.dataset.test}`);
    btn.disabled = true;
    out.className = "test-result";
    out.textContent = "Testing…";
    try {
      const r = await call(`/api/v1/server-settings/test/${btn.dataset.test}`, { method: "POST", body: { values: changes().values } });
      out.className = `test-result ${r.ok ? "ok" : "bad"}`;
      out.textContent = r.message;
    } catch (e) {
      out.className = "test-result bad";
      out.textContent = e.body?.detail?.fields ? Object.values(e.body.detail.fields)[0] : e.message;
    } finally { btn.disabled = false; }
  }

  async function save(e) {
    e.preventDefault();
    const btn = document.getElementById("save");
    btn.disabled = true;
    try {
      snap = await call("/api/v1/server-settings", { method: "PUT", body: changes() });
      cleared.clear(); reset.clear(); errors = {};
      base = initial();
      draw();
      document.getElementById("restart-banner")?.scrollIntoView({ block: "nearest" });
    } catch (err) {
      const fields = err.body?.detail?.fields;
      if (fields) {
        errors = fields;
        const keep = current();
        draw();
        for (const [k, v] of Object.entries(keep)) { const el = form().elements[k]; if (el) el.value = v; }
        dirty();
        document.querySelector(".field-error")?.scrollIntoView({ block: "center", behavior: "smooth" });
      } else {
        const bar = document.getElementById("dirty-text");
        bar.textContent = err.message;
      }
    } finally { const b = document.getElementById("save"); if (b) b.disabled = false; }
  }

  draw();
}
