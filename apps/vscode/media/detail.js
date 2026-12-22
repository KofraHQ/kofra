(function () {
  const vscode = acquireVsCodeApi();
  const app = document.getElementById("app");
  const { el, icon, tile, compact, day, applyBrand } = window.kofra;
  let state = null, tab = "details";
  const send = (m) => vscode.postMessage(m);
  const kv = (rows) => el("dl", { class: "kv" }, rows.filter(Boolean).map(([k, v]) => [el("dt", {}, k), el("dd", {}, v)]));

  function actions(e) {
    const a = [];
    if (e.busy) a.push(el("button", { disabled: true }, el("span", { class: "spinner", "aria-hidden": "true" }), "Installing"));
    else if (e.status === "incompatible") a.push(el("span", { class: "chip warn lg" }, icon("warning", 14), `Needs VS Code ${e.engine} (you have ${e.vscodeVersion})`));
    else if (e.status === "updateAvailable") a.push(el("button", { onclick: () => send({ type: "install" }) }, icon("arrowUp", 14), `Update to ${e.version}`));
    else if (e.status === "notInstalled") a.push(el("button", { onclick: () => send({ type: "install" }) }, icon("download", 14), "Install"));
    else a.push(el("span", { class: "installed lg" }, icon("check", 16), "Installed " + e.installedVersion));
    if (e.installedVersion) a.push(el("button", { class: "secondary", onclick: () => send({ type: "uninstall" }) }, "Uninstall"));
    a.push(el("button", { class: "secondary", onclick: () => send({ type: "openStore" }) }, icon("external", 14), "Open in the store"));
    return a;
  }

  function sideBox(e) {
    const copy = el("button", { class: "icon-btn", title: "Copy the extension's ID", "aria-label": "Copy the extension's ID", onclick: () => { send({ type: "copy", text: e.id }); copy.replaceChildren(icon("check", 14)); copy.title = "Copied"; } }, icon("copy", 14));
    return el("aside", { class: "side" },
      el("section", {}, el("h3", {}, "Installation"), el("div", { class: "copy" }, el("code", {}, e.id), copy), kv([
        ["Latest", e.version], ["Installed", e.installedVersion || "Not installed"],
        ["Needs VS Code", `${e.engine || "any"}${e.status === "incompatible" ? " (not met)" : ""}`], ["Your VS Code", e.vscodeVersion],
      ])),
      el("section", {}, el("h3", {}, "More information"), kv([
        ["Publisher", e.publisher], ["Installs", e.installs.toLocaleString()],
        e.ratingCount ? ["Rating", `${e.rating.toFixed(1)} from ${e.ratingCount}`] : null,
        e.published ? ["Published", day(e.published)] : null, e.updated ? ["Last updated", day(e.updated)] : null,
        ["Store", el("button", { class: "link", onclick: () => send({ type: "openStore" }) }, e.host)],
      ])),
      e.dependencies.length ? el("section", {}, el("h3", {}, "Needs these extensions"), el("div", { class: "chips" }, e.dependencies.map((d) => el("span", {}, d)))) : null,
      e.categories.length ? el("section", {}, el("h3", {}, "Categories"), el("div", { class: "chips" }, e.categories.map((d) => el("span", {}, d)))) : null,
      e.tags.length ? el("section", {}, el("h3", {}, "Tags"), el("div", { class: "chips" }, e.tags.slice(0, 20).map((d) => el("span", {}, d)))) : null);
  }

  function md(html, empty) { return html ? el("div", { class: "md", html }) : el("div", { class: "empty" }, empty); }

  function body(e) {
    if (tab === "versions") {
      return el("div", { class: "table" }, el("table", { class: "versions" }, el("thead", {}, el("tr", {}, ["Version", "Released", "Needs VS Code", ""].map((h) => el("th", {}, h)))),
        el("tbody", {}, e.versions.map((v) => el("tr", {},
          el("td", {}, el("span", { class: "mono" }, v.version), v.version === e.installedVersion ? el("span", { class: "chip ok" }, "Installed") : null, v.preRelease ? el("span", { class: "chip warn" }, "Pre-release") : null),
          el("td", {}, day(v.date)), el("td", {}, v.engine || "any"),
          el("td", {}, v.compatible ? (v.version === e.installedVersion ? "" : el("button", { class: "pill secondary", disabled: e.busy, onclick: () => send({ type: "install", version: v.version }) }, e.installedVersion ? "Install this version" : "Install")) : el("span", { class: "muted" }, "Not compatible")))))));
    }
    return el("div", { class: "cols" }, tab === "changelog" ? md(e.changelogHtml, "This extension has no changelog.") : md(e.readmeHtml, "This extension has no README."), sideBox(e));
  }

  function render() {
    const e = state;
    if (!e) return;
    const meta = [
      el("span", {}, icon("download", 14), compact(e.installs) + " installs"),
      e.ratingCount ? el("span", { class: "rating" }, icon("star", 14), `${e.rating.toFixed(1)}`, el("span", { class: "muted" }, ` (${e.ratingCount})`)) : null,
      e.updated ? el("span", {}, icon("clock", 14), "Updated " + day(e.updated)) : null,
    ];
    const tabs = [["details", "Details"], ["changelog", "Changelog"], ["versions", "Versions", e.versions.length]];
    app.replaceChildren(el("div", { class: "wrap" },
      el("div", { class: "hero" }, tile(e), el("div", { class: "hero-text" },
        el("h1", {}, e.displayName),
        el("div", { class: "pub" }, el("span", {}, e.publisher), el("span", { class: "ver" }, "v" + e.version)),
        el("div", { class: "meta" }, meta),
        e.description ? el("p", { class: "desc" }, e.description) : null,
        el("div", { class: "actions" }, actions(e)))),
      e.error ? el("div", { class: "error", role: "alert" }, icon("warning", 16), el("div", {}, e.error)) : null,
      el("div", { class: "tabs", role: "tablist" }, tabs.map(([id, label, n]) =>
        el("button", { role: "tab", "aria-selected": String(tab === id), onclick: () => { tab = id; render(); } }, label, n != null ? el("span", { class: "count" }, String(n)) : null))),
      body(e)));
  }

  // Only VS Code posts to this view, from the view's own origin; anything else is ignored.
  window.addEventListener("message", (ev) => { if (ev.origin !== window.origin) return; if (ev.data?.type === "state") { state = ev.data.state; applyBrand(state?.brand); render(); } });
  document.addEventListener("click", (ev) => { const a = ev.target.closest?.("a[data-link]"); if (a) { ev.preventDefault(); send({ type: "link", url: a.dataset.link }); } });
  send({ type: "ready" });
})();
