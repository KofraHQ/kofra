import { ApiError, api, esc, icon, toast, typeOf } from "/assets/ui.js";

export async function render(view, ctx) {
  ctx.setTitle("Settings");
  ctx.setCrumbs([["Admin"], ["Settings"]]);
  const s = await api("/api/v1/store/settings");
  const p = s.policy;
  view.innerHTML = `
    <div class="page-head"><div><h1>Settings</h1><p>How ${esc(s.name)} looks and who can do what.</p></div></div>
    <form id="form" class="settings">
      <section class="card panel"><div class="panel-head"><h2>Store</h2></div>
        <div class="field"><label class="label" for="name">Store name</label><input class="input" id="name" name="name" maxlength="80" value="${esc(s.name)}"></div>
        <div class="field"><label class="label" for="tagline">Description</label><input class="input" id="tagline" name="tagline" maxlength="160" value="${esc(s.tagline ?? "")}"></div>
        <div class="field"><label class="label" for="support">Support email</label><input class="input" id="support" name="supportEmail" type="email" value="${esc(s.supportEmail ?? "")}"></div>
      </section>

      <section class="card panel"><div class="panel-head"><h2>Appearance</h2></div>
        <div class="field"><label class="label" for="primary">Brand colour</label>
          <div class="color-input"><input type="color" id="primary-picker" value="${esc(s.theme.colors.primary)}" aria-label="Pick brand colour"><input class="input" id="primary" name="primary" maxlength="7" value="${esc(s.theme.colors.primary)}"></div>
          <p class="check-line" id="contrast"></p></div>
        <div class="field"><span class="label">Appearance</span><div class="segmented">
          ${[["light", "Light"], ["system", "System"], ["dark", "Dark"]].map(([v, l]) => `<label><input type="radio" name="mode" value="${v}" ${s.theme.mode === v ? "checked" : ""}>${l}</label>`).join("")}</div></div>
        <div class="field"><span class="label">Corners</span><div class="segmented">
          ${[[4, "Sharp"], [8, "Default"], [12, "Round"]].map(([v, l]) => `<label><input type="radio" name="radius" value="${v}" ${s.theme.radius === v ? "checked" : ""}>${l}</label>`).join("")}</div></div>
      </section>

      <section class="card panel"><div class="panel-head"><h2>Access and review</h2></div>
        <label class="switch-row"><input type="checkbox" name="requireSignIn" ${p.requireSignIn ? "checked" : ""}><span><b>Require sign-in to browse and download</b><span class="help">Turn off to let anyone on your network see and download apps.</span></span></label>
        <div class="field"><label class="label" for="review">Review before publishing</label><select class="select" id="review" name="reviewMode">
          <option value="new-apps" ${p.reviewMode === "new-apps" ? "selected" : ""}>A new app's first release</option>
          <option value="every-release" ${p.reviewMode === "every-release" ? "selected" : ""}>Every release</option>
          <option value="auto" ${p.reviewMode === "auto" ? "selected" : ""}>Never — publish immediately</option></select>
          <p class="help">Admins' own releases are always published immediately.</p></div>
        <div class="field"><label class="label" for="max">Largest file people can upload</label>
          <div class="input-group"><input class="input num" id="max" name="maxUploadMb" type="number" min="1" max="65536" value="${Math.round(p.maxUploadBytes / 1024 ** 2)}"><span class="addon" style="border-left:0;border-right:1px solid var(--kofra-color-border-strong);border-radius:0 var(--kofra-radius-md) var(--kofra-radius-md) 0">MB</span></div></div>
      </section>

      <section class="card panel"><div class="panel-head"><h2>Sign-in</h2></div>
        <ul class="facts">
          <li>${icon("key-round")}<span><b>Email and password</b><span class="help">Always on, for accounts added on the People page.</span></span><span class="badge badge-success badge-dot">On</span></li>
          <li>${icon("users")}<span><b>LDAP / Active Directory</b><span class="help">${s.ldapEnabled ? "Connected. Change it in the server configuration file." : "Set <code>KOFRA_LDAP_URL</code> and related settings in the server configuration file, then restart. See the install guide."}</span></span>
            <span class="badge badge-dot ${s.ldapEnabled ? "badge-success" : ""}">${s.ldapEnabled ? "On" : "Off"}</span></li>
          <li>${icon("layers")}<span><b>Database</b><span class="help">${s.database === "embedded" ? "Built-in database, stored with the server's data." : "External PostgreSQL server."}</span></span></li>
        </ul>
        <p class="help">App types accepted: ${s.enabledAppTypes.map((t) => esc(typeOf(t).label)).join(", ")}.</p>
      </section>

      <div class="form-actions sticky-actions"><button class="btn btn-primary" type="submit">Save settings</button></div>
    </form>`;

  const form = view.querySelector("#form");
  const check = async () => {
    const hex = form.primary.value;
    if (!/^#[0-9a-f]{6}$/i.test(hex)) return;
    const { issues } = await api("/api/v1/theme/preview", { method: "POST", body: { colors: { primary: hex } } });
    const bad = issues.find((i) => i.pair.startsWith("button") || i.pair.startsWith("primary"));
    const el = view.querySelector("#contrast");
    el.className = `check-line ${bad ? "bad" : "ok"}`;
    el.innerHTML = bad ? `${icon("triangle-alert")}<span>Too light to read on white (${bad.ratio}:1)</span>` : `${icon("circle-check")}<span>Readable in light and dark mode</span>`;
  };
  view.querySelector("#primary-picker").addEventListener("input", (e) => { form.primary.value = e.target.value.toUpperCase(); check(); });
  form.primary.addEventListener("input", check);
  check();

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = new FormData(form);
    try {
      await api("/api/v1/store", {
        method: "PATCH",
        body: {
          name: f.get("name"),
          tagline: f.get("tagline") || null,
          supportEmail: f.get("supportEmail") || null,
          theme: { colors: { primary: String(f.get("primary")).toUpperCase() }, mode: f.get("mode"), radius: Number(f.get("radius")) },
          policy: { requireSignIn: f.has("requireSignIn"), reviewMode: f.get("reviewMode"), maxUploadBytes: Number(f.get("maxUploadMb")) * 1024 ** 2 },
        },
      });
      toast("Settings saved");
      setTimeout(() => location.reload(), 600);
    } catch (err) {
      toast(err instanceof ApiError ? `${err.message} ${err.detailText}` : "Couldn't save", "error");
    }
  });
}
