(function () {
  const vscode = acquireVsCodeApi();
  const app = document.getElementById("app");
  let state = null, typing;
  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) { if (k === "class") n.className = v; else if (k.startsWith("on")) n.addEventListener(k.slice(2), v); else if (v !== false && v != null) n.setAttribute(k, v === true ? "" : v); }
    for (const c of kids.flat(Infinity)) if (c != null && c !== false) n.append(c);
    return n;
  };
  const compact = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1e3 ? (n / 1e3).toFixed(1) + "k" : String(n));
  const tile = (e, cls = "") => {
    const t = el("div", { class: "tile " + cls, style: `--tile:${e.color}`, "aria-hidden": "true" });
    if (e.icon) t.append(el("img", { src: e.icon, alt: "" })); else t.textContent = e.initials;
    return t;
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
        el("div", { class: "tile big", style: "--tile:#4f46e5" }, "K"),
        el("b", {}, "Your organisation's extensions"),
        el("p", { class: "muted" }, "Connect VS Code to a Kofra store to browse, install and update the extensions your team publishes."),
        el("button", { onclick: () => send({ type: "connect" }) }, "Connect to a store")));
      return;
    }
    app.append(el("div", { class: "head" },
      el("div", { class: "tile mark", style: "--tile:#4f46e5", "aria-hidden": "true" }, "K"),
      el("div", { class: "t" }, el("b", {}, "Kofra store"), el("span", { class: "muted", title: s.host }, el("span", { class: "dot" + (s.error ? " bad" : "") }), s.host)),
      el("button", { class: "secondary", title: "Refresh", "aria-label": "Refresh", style: "margin-left:auto;padding:2px 8px", onclick: () => send({ type: "refresh" }) }, "↻")));
    app.append(el("div", { class: "search" }, el("input", { id: "q", type: "search", placeholder: "Search extensions", "aria-label": "Search extensions", value: s.filter, oninput: (ev) => { clearTimeout(typing); const v = ev.target.value; typing = setTimeout(() => send({ type: "search", text: v }), 250); } })));
    if (s.updates) app.append(el("div", { class: "banner" }, el("span", {}, `${s.updates} update${s.updates === 1 ? "" : "s"} available`), el("button", { disabled: s.busyAny, onclick: () => send({ type: "updateAll" }) }, "Update all")));
    if (s.error) {
      app.append(el("div", { class: "error", role: "alert" }, s.error, el("div", { style: "margin-top:6px" }, el("button", { class: "link", onclick: () => send({ type: "connect" }) }, "Check the address and token"))));
    } else if (s.loading && !s.items.length) {
      app.append(el("div", {}, el("div", { class: "skeleton" }), el("div", { class: "skeleton" }), el("div", { class: "skeleton" })));
    } else if (!s.items.length) {
      app.append(el("div", { class: "state muted" }, s.filter ? `Nothing matches “${s.filter}”.` : "The store has no extensions yet."));
    } else {
      app.append(el("div", { class: "list" }, s.items.map(card)));
    }
    app.append(el("div", { class: "state muted", style: "padding-top:0" }, el("button", { class: "link", onclick: () => send({ type: "disconnect" }) }, "Disconnect")));
    if (focused) { const q = document.getElementById("q"); q.focus(); q.setSelectionRange(focused.start, focused.start); }
  }

  window.addEventListener("message", (ev) => { if (ev.data?.type === "state") { state = ev.data.state; render(); } });
  send({ type: "ready" });
})();
