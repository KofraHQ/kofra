(function () {
  const vscode = acquireVsCodeApi();
  const app = document.getElementById("app");
  let state = null, typing;
  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) { if (k === "class") n.className = v;
      // The page's security policy refuses style attributes, so styles go through the DOM instead (which it allows).
      else if (k === "style") { for (const d of String(v).split(";")) { const i = d.indexOf(":"); if (i > 0) n.style.setProperty(d.slice(0, i).trim(), d.slice(i + 1).trim()); } }
      else if (k.startsWith("on")) n.addEventListener(k.slice(2), v); else if (v !== false && v != null) n.setAttribute(k, v === true ? "" : v); }
    for (const c of kids.flat(Infinity)) if (c != null && c !== false) n.append(c);
    return n;
  };
  const compact = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1e3 ? (n / 1e3).toFixed(1) + "k" : String(n));
  const tile = (e, cls = "") => {
    const t = el("div", { class: "tile " + cls, style: `--tile:${e.color}`, "aria-hidden": "true" });
    if (e.icon) t.append(el("img", { src: e.icon, alt: "" })); else t.textContent = e.initials;
    return t;
  };
  // The Kofra mark: a shop front with a download arrow, the same glyph as the activity bar icon.
  const logo = (cls, size) => {
    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    for (const [k, v] of Object.entries({ viewBox: "0 0 24 24", width: size, height: size, fill: "none", stroke: "#fff", "stroke-width": "1.8", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" })) svg.setAttribute(k, v);
    for (const d of ["M3 9l1.5-4.5h15L21 9", "M4 9h16v10.5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V9z", "M9 14l3 3 3-3M12 10.5V17"]) { const p = document.createElementNS(ns, "path"); p.setAttribute("d", d); svg.append(p); }
    return el("div", { class: "tile " + cls, style: "--tile:#4f46e5", "aria-hidden": "true" }, svg);
  };
  const send = (m) => vscode.postMessage(m);

  function buttonFor(e) {
    if (e.status === "incompatible") return el("span", { class: "pill warn", title: `Needs VS Code ${e.engine}` }, "Needs " + e.engine);
    if (e.busy) return el("button", { disabled: true }, "Installing…");
    if (e.status === "updateAvailable") return el("button", { onclick: (ev) => { ev.stopPropagation(); send({ type: "install", id: e.id }); } }, "Update");
    if (e.status === "upToDate") return el("span", { class: "muted" }, "✓ Installed");
    return el("button", { onclick: (ev) => { ev.stopPropagation(); send({ type: "install", id: e.id }); } }, "Install");
  }

  function card(e) {
    const open = () => send({ type: "open", id: e.id });
    return el("div", { class: "card", role: "button", tabindex: "0", "aria-label": `${e.displayName}, ${e.publisher}`, onclick: open, onkeydown: (ev) => { if (ev.key === "Enter") open(); } },
      tile(e),
      el("div", { class: "body" },
        el("div", { class: "row" }, el("span", { class: "name" }, e.displayName), el("span", { class: "pill" }, e.version)),
        el("div", { class: "by muted" }, e.publisher),
        el("div", { class: "desc" }, e.description || "No description."),
        el("div", { class: "foot" },
          el("div", { class: "stats" }, el("span", { title: "Installs" }, "⬇ " + compact(e.installs)), e.ratingCount ? el("span", { title: `${e.ratingCount} ratings` }, "★ " + e.rating.toFixed(1)) : null),
          buttonFor(e))));
  }

  function render() {
    const s = state;
    if (!s) return;
    const focused = document.activeElement?.id === "q" ? { start: document.activeElement.selectionStart } : null;
    app.replaceChildren();
    if (!s.connected) {
      app.append(el("div", { class: "state" },
        logo("big", 32),
        el("b", {}, "Your organisation's extensions"),
        el("p", { class: "muted" }, "Connect VS Code to your Kofra store and sign in with your usual account to browse, install and update the extensions your team publishes."),
        el("button", { onclick: () => send({ type: "connect" }) }, "Connect to a store")));
      return;
    }
    const storeMark = s.storeLogo ? el("div", { class: "tile mark logo", "aria-hidden": "true" }, el("img", { src: s.storeLogo, alt: "" })) : logo("mark", 20);
    app.append(el("div", { class: "head" },
      storeMark,
      el("div", { class: "t" },
        el("b", { title: s.storeName || "Kofra store" }, s.storeName || "Kofra store"),
        el("span", { class: "muted", title: s.host }, el("span", { class: "dot" + (s.error ? " bad" : "") }), s.signedIn ? `${s.user} · ${s.host}` : s.host)),
      el("button", { class: "secondary", title: "Refresh", "aria-label": "Refresh", style: "margin-left:auto;padding:2px 8px", onclick: () => send({ type: "refresh" }) }, "↻")));
    app.append(el("div", { class: "search" }, el("input", { id: "q", type: "search", placeholder: "Search extensions", "aria-label": "Search extensions", value: s.filter, oninput: (ev) => { clearTimeout(typing); const v = ev.target.value; typing = setTimeout(() => send({ type: "search", text: v }), 250); } })));
    if (s.updates) app.append(el("div", { class: "banner" }, el("span", {}, `${s.updates} update${s.updates === 1 ? "" : "s"} available`), el("button", { disabled: s.busyAny, onclick: () => send({ type: "updateAll" }) }, "Update all")));
    if (s.error) {
      app.append(el("div", { class: "error", role: "alert" }, s.error, el("div", { style: "margin-top:6px" },
        s.needsSignIn ? el("button", { onclick: () => send({ type: "signIn" }) }, "Sign in")
          : el("button", { class: "link", onclick: () => send({ type: "connect" }) }, "Check the store's address"))));
    } else if (s.loading && !s.items.length) {
      app.append(el("div", {}, el("div", { class: "skeleton" }), el("div", { class: "skeleton" }), el("div", { class: "skeleton" })));
    } else if (!s.items.length) {
      app.append(el("div", { class: "state muted" }, s.filter ? `Nothing matches “${s.filter}”.` : "The store has no extensions yet."));
    } else {
      app.append(el("div", { class: "list" }, s.items.map(card)));
    }
    app.append(el("div", { class: "state muted foot-links", style: "padding-top:0" },
      !s.signedIn && !s.error ? el("button", { class: "link", onclick: () => send({ type: "signIn" }) }, "Sign in") : null,
      el("button", { class: "link", onclick: () => send({ type: "disconnect" }) }, s.signedIn ? "Sign out" : "Disconnect")));
    if (focused) { const q = document.getElementById("q"); q.focus(); q.setSelectionRange(focused.start, focused.start); }
  }

  window.addEventListener("message", (ev) => { if (ev.data?.type === "state") { state = ev.data.state; render(); } });
  send({ type: "ready" });
})();
