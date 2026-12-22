(function () {
  const vscode = acquireVsCodeApi();
  const app = document.getElementById("app");
  const { el, icon, mark, tile, compact, applyBrand } = window.kofra;
  let state = null, typing;
  const send = (m) => vscode.postMessage(m);
  const stop = (fn) => (ev) => { ev.stopPropagation(); fn(); };

  function buttonFor(e) {
    if (e.status === "incompatible") return el("span", { class: "chip warn", title: `Needs VS Code ${e.engine}` }, icon("warning", 12), "Needs " + e.engine);
    if (e.busy) return el("button", { class: "pill secondary", disabled: true }, el("span", { class: "spinner", "aria-hidden": "true" }), "Installing");
    if (e.status === "updateAvailable") return el("button", { class: "pill", onclick: stop(() => send({ type: "install", id: e.id })) }, "Update");
    if (e.status === "upToDate") return el("span", { class: "installed" }, icon("check", 14), "Installed");
    return el("button", { class: "pill", onclick: stop(() => send({ type: "install", id: e.id })) }, "Install");
  }

  function card(e) {
    const open = () => send({ type: "open", id: e.id });
    return el("div", { class: "card", role: "button", tabindex: "0", "aria-label": `${e.displayName} by ${e.publisher}`, onclick: open, onkeydown: (ev) => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); open(); } } },
      tile(e),
      el("div", { class: "body" },
        el("div", { class: "row" }, el("span", { class: "name", title: e.displayName }, e.displayName), el("span", { class: "ver" }, "v" + e.version)),
        el("div", { class: "by" }, e.publisher),
        el("div", { class: "desc" }, e.description || "No description."),
        el("div", { class: "foot" },
          el("div", { class: "stats" },
            el("span", { title: `${e.installs.toLocaleString()} installs` }, icon("download", 12), compact(e.installs)),
            e.ratingCount ? el("span", { class: "rating", title: `${e.rating.toFixed(1)} from ${e.ratingCount} ratings` }, icon("star", 12), e.rating.toFixed(1)) : null),
          buttonFor(e))));
  }

  function render() {
    const s = state;
    if (!s) return;
    const focused = document.activeElement?.id === "q" ? { start: document.activeElement.selectionStart } : null;
    app.replaceChildren();
    if (!s.connected) {
      app.append(el("div", { class: "welcome" },
        el("div", { class: "welcome-mark" }, mark(56)),
        el("h2", {}, "Your team's extensions"),
        el("p", {}, "Connect VS Code to your Kofra store and sign in with your usual account to browse, install and update the extensions your team publishes."),
        el("button", { class: "wide", onclick: () => send({ type: "connect" }) }, icon("plug", 14), "Connect to a store")));
      return;
    }
    const brand = s.storeLogo ? el("div", { class: "brand logo", "aria-hidden": "true" }, el("img", { src: s.storeLogo, alt: "" })) : el("div", { class: "brand" }, mark(26));
    app.append(el("header", { class: "head" },
      brand,
      el("div", { class: "t" },
        el("b", { title: s.storeName || "Kofra store" }, s.storeName || "Kofra store"),
        el("span", { class: "sub", title: s.host }, el("span", { class: "dot" + (s.error ? " bad" : ""), role: "img", "aria-label": s.error ? "Not connected" : "Connected" }), el("span", {}, s.signedIn ? `${s.user} · ${s.host}` : s.host))),
      el("button", { class: "icon-btn", title: "Refresh", "aria-label": "Refresh", onclick: () => send({ type: "refresh" }) }, icon("refresh", 16))));
    app.append(el("div", { class: "search" }, icon("search", 14),
      el("input", { id: "q", type: "search", placeholder: "Search extensions", "aria-label": "Search extensions", value: s.filter, oninput: (ev) => { clearTimeout(typing); const v = ev.target.value; typing = setTimeout(() => send({ type: "search", text: v }), 250); } })));
    if (s.updates) app.append(el("div", { class: "banner" },
      el("span", { class: "badge-icon" }, icon("arrowUp", 14)),
      el("div", { class: "t" }, el("b", {}, `${s.updates} update${s.updates === 1 ? "" : "s"} available`), el("span", {}, "Get the newest versions in one go.")),
      el("button", { class: "pill", disabled: s.busyAny, onclick: () => send({ type: "updateAll" }) }, "Update all")));
    if (s.error) {
      app.append(el("div", { class: "error", role: "alert" }, icon("warning", 16), el("div", {}, el("div", {}, s.error),
        s.needsSignIn ? el("button", { class: "pill", onclick: () => send({ type: "signIn" }) }, "Sign in")
          : el("button", { class: "link", onclick: () => send({ type: "connect" }) }, "Check the store's address"))));
    } else if (s.loading && !s.items.length) {
      app.append(el("div", { class: "list", "aria-busy": "true" }, [0, 1, 2, 3].map(() => el("div", { class: "skeleton" }, el("i"), el("div", {}, el("i"), el("i"), el("i"))))));
    } else if (!s.items.length) {
      app.append(el("div", { class: "empty" }, icon("search", 20), el("p", {}, s.filter ? `Nothing matches “${s.filter}”.` : "The store has no extensions yet.")));
    } else {
      app.append(el("div", { class: "section" }, el("span", {}, s.filter ? "Results" : "Extensions"), el("span", {}, String(s.items.length))));
      app.append(el("div", { class: "list" }, s.items.map(card)));
    }
    app.append(el("footer", { class: "foot-links" },
      !s.signedIn && !s.error ? el("button", { class: "link", onclick: () => send({ type: "signIn" }) }, "Sign in") : null,
      el("button", { class: "link", onclick: () => send({ type: "disconnect" }) }, s.signedIn ? "Sign out" : "Disconnect")));
    if (focused) { const q = document.getElementById("q"); q.focus(); q.setSelectionRange(focused.start, focused.start); }
  }

  // Only VS Code posts to this view, from the view's own origin; anything else is ignored.
  window.addEventListener("message", (ev) => { if (ev.origin !== window.origin) return; if (ev.data?.type === "state") { state = ev.data.state; applyBrand(state?.brand); render(); } });
  send({ type: "ready" });
})();
