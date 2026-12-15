(function () {
  const vscode = acquireVsCodeApi();
  const app = document.getElementById("app");
  let state = null, tab = "details";
  const send = (m) => vscode.postMessage(m);
  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) { if (k === "class") n.className = v;
      // The page's security policy refuses style attributes, so styles go through the DOM instead (which it allows).
      else if (k === "style") { for (const d of String(v).split(";")) { const i = d.indexOf(":"); if (i > 0) n.style.setProperty(d.slice(0, i).trim(), d.slice(i + 1).trim()); } }
      else if (k === "html") n.innerHTML = v; else if (k.startsWith("on")) n.addEventListener(k.slice(2), v); else if (v !== false && v != null) n.setAttribute(k, v === true ? "" : v); }
    for (const c of kids.flat(Infinity)) if (c != null && c !== false) n.append(c);
    return n;
  };
  const compact = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1e3 ? (n / 1e3).toFixed(1) + "k" : String(n));
  const day = (s) => { const d = new Date(s); return isNaN(d) ? "" : d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }); };
  const kv = (rows) => el("dl", { class: "kv" }, rows.filter(Boolean).map(([k, v]) => [el("dt", {}, k), el("dd", {}, v)]));

  function actions(e) {
    const a = [];
    if (e.busy) a.push(el("button", { disabled: true }, "Installing…"));
    else if (e.status === "incompatible") a.push(el("span", { class: "pill warn" }, `Needs VS Code ${e.engine} (you have ${e.vscodeVersion})`));
    else if (e.status === "updateAvailable") a.push(el("button", { onclick: () => send({ type: "install" }) }, `Update to ${e.version}`));
    else if (e.status === "notInstalled") a.push(el("button", { onclick: () => send({ type: "install" }) }, "Install"));
    else a.push(el("span", { class: "pill" }, "✓ Installed " + e.installedVersion));
    if (e.installedVersion) a.push(el("button", { class: "secondary", onclick: () => send({ type: "uninstall" }) }, "Uninstall"));
    a.push(el("button", { class: "secondary", onclick: () => send({ type: "openStore" }) }, "Open in the store"));
    return a;
  }

  function sideBox(e) {
    const copy = el("button", { class: "secondary", onclick: (ev) => { send({ type: "copy", text: e.id }); ev.target.textContent = "Copied"; } }, "Copy");
    return el("aside", { class: "side" },
      el("section", {}, el("h3", {}, "Installation"), el("div", { class: "copy", style: "margin-bottom:8px" }, el("code", {}, e.id), copy), kv([
        ["Latest", e.version], ["Installed", e.installedVersion || "Not installed"],
        ["Needs VS Code", `${e.engine || "any"}${e.status === "incompatible" ? " (not met)" : ""}`], ["Your VS Code", e.vscodeVersion],
      ])),
      el("section", {}, el("h3", {}, "More information"), kv([
        ["Publisher", e.publisher], ["Installs", e.installs.toLocaleString()],
        e.ratingCount ? ["Rating", `★ ${e.rating.toFixed(1)} (${e.ratingCount})`] : null,
        e.published ? ["Published", day(e.published)] : null, e.updated ? ["Last updated", day(e.updated)] : null,
        ["Store", el("button", { class: "link", onclick: () => send({ type: "openStore" }) }, e.host)],
      ])),
      e.dependencies.length ? el("section", {}, el("h3", {}, "Needs these extensions"), el("div", { class: "chips" }, e.dependencies.map((d) => el("span", {}, d)))) : null,
      e.categories.length ? el("section", {}, el("h3", {}, "Categories"), el("div", { class: "chips" }, e.categories.map((d) => el("span", {}, d)))) : null,
      e.tags.length ? el("section", {}, el("h3", {}, "Tags"), el("div", { class: "chips" }, e.tags.slice(0, 20).map((d) => el("span", {}, d)))) : null);
  }

  function md(html, empty) { return html ? el("div", { class: "md", html }) : el("div", { class: "empty muted" }, empty); }

  function body(e) {
    if (tab === "versions") {
      return el("table", { class: "versions" }, el("thead", {}, el("tr", {}, ["Version", "Released", "Needs VS Code", ""].map((h) => el("th", {}, h)))),
        el("tbody", {}, e.versions.map((v) => el("tr", {},
          el("td", {}, v.version, v.version === e.installedVersion ? el("span", { class: "pill", style: "margin-left:8px" }, "installed") : null, v.preRelease ? el("span", { class: "pill warn", style: "margin-left:8px" }, "pre-release") : null),
          el("td", {}, day(v.date)), el("td", {}, v.engine || "any"),
          el("td", {}, v.compatible ? (v.version === e.installedVersion ? "" : el("button", { class: "secondary", disabled: e.busy, onclick: () => send({ type: "install", version: v.version }) }, e.installedVersion ? "Install this version" : "Install")) : el("span", { class: "muted" }, "Not compatible"))))));
    }
    return el("div", { class: "cols" }, tab === "changelog" ? md(e.changelogHtml, "This extension has no changelog.") : md(e.readmeHtml, "This extension has no README."), sideBox(e));
  }

  function render() {
    const e = state;
    if (!e) return;
    const t = el("div", { class: "tile", style: `--tile:${e.color}`, "aria-hidden": "true" });
    if (e.icon) t.append(el("img", { src: e.icon, alt: "" })); else t.textContent = e.initials;
    app.replaceChildren(el("div", { class: "wrap" },
      el("div", { class: "hero" }, t, el("div", {},
        el("h1", {}, e.displayName, " ", el("span", { class: "pill" }, e.version)),
        el("div", { class: "pub muted" }, e.publisher),
        el("div", { class: "stats" }, el("span", {}, "⬇ " + compact(e.installs) + " installs"), e.ratingCount ? el("span", {}, `★ ${e.rating.toFixed(1)} (${e.ratingCount})`) : null, e.updated ? el("span", {}, "Updated " + day(e.updated)) : null),
        el("div", { class: "desc" }, e.description || ""),
        el("div", { class: "actions" }, actions(e)))),
      e.error ? el("div", { class: "error", role: "alert", style: "margin:16px 0 0" }, e.error) : null,
      el("div", { class: "tabs", role: "tablist" }, [["details", "Details"], ["changelog", "Changelog"], ["versions", `Versions (${e.versions.length})`]].map(([id, label]) =>
        el("button", { role: "tab", "aria-selected": String(tab === id), onclick: () => { tab = id; render(); } }, label))),
      body(e)));
  }

  window.addEventListener("message", (ev) => { if (ev.data?.type === "state") { state = ev.data.state; render(); } });
  document.addEventListener("click", (ev) => { const a = ev.target.closest?.("a[data-link]"); if (a) { ev.preventDefault(); send({ type: "link", url: a.dataset.link }); } });
  send({ type: "ready" });
})();
