// Kofra Desktop's window: start-up, routing, search, the account menu, sign-in and the
// connect screen. Pages live in pages.js; the shared pieces in core.js.
import {
  appIcon, applyAppearance, applyTheme, avatar, catalogue, esc, findApp, icon, installApp, invoke, listen,
  loadInstalled, modal, openApp, problem, refreshButtons, state, toast, typeOf, updateBadge,
} from "./core.js";
import * as pages from "./pages.js";

const $ = (s) => document.querySelector(s);
const page = $("#page");

/* ---------------- start-up ---------------- */

async function start() {
  state.boot = await invoke("boot");
  applyAppearance(state.boot.appearance);
  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => applyAppearance(state.boot.appearance));
  document.addEventListener("appearance", () => applyAppearance(state.boot.appearance));

  listen("install-progress", (p) => {
    if (p.stage === "done") state.progress.delete(p.slug);
    else state.progress.set(p.slug, p);
    refreshButtons(p.slug);
  });
  listen("installed-changed", async () => { await loadInstalled(); });
  listen("updates", (list) => {
    state.updates = new Map(list.map((u) => [u.slug, u]));
    updateBadge();
    list.forEach((u) => refreshButtons(u.slug));
  });
  listen("navigate", (hash) => { location.hash = hash; });
  listen("self-update", renderSelfUpdate);

  if (state.boot.mode === "connect") showConnect();
  else await enterStore();
}

async function enterStore() {
  $("#connect").hidden = true;
  $("#app").hidden = false;
  state.apps = null;
  state.updates = new Map();
  try {
    state.store = await invoke("store_info");
    state.boot = await invoke("boot"); // store_info may have signed us out
  } catch (e) {
    state.store = { name: "Kofra" };
    page.innerHTML = problem(e);
  }
  applyTheme(state.store.theme);
  $("#store-name").textContent = state.store.name || "Kofra";
  document.title = state.store.name || "Kofra";
  renderAccount();
  renderNotice();
  await loadInstalled().catch(() => {});
  invoke("check_updates").then((list) => {
    state.updates = new Map(list.map((u) => [u.slug, u]));
    updateBadge();
    list.forEach((u) => refreshButtons(u.slug));
  }).catch(() => {});
  route();
}

function renderNotice() {
  const n = $("#notice");
  if (state.boot.mode === "samples") {
    n.hidden = false;
    n.innerHTML = `${icon("sparkles")}<span>You're exploring sample apps. Installs are simulated, so nothing runs on your computer.</span><button class="btn primary" id="notice-connect">Connect your store</button>`;
    $("#notice-connect").onclick = showConnect;
  } else if (state.store?.requireSignIn && !state.boot.user) {
    n.hidden = false;
    n.innerHTML = `${icon("lock")}<span>${esc(state.store.name)} shows its apps to people who sign in.</span><button class="btn primary" id="notice-in">Sign in</button>`;
    $("#notice-in").onclick = signIn;
  } else {
    n.hidden = true;
  }
}

/** A new version of Kofra Desktop itself: offer it, then show its download and any failure. */
function renderSelfUpdate(u) {
  state.selfUpdate = u;
  const n = $("#self-update");
  if (!u) { n.hidden = true; return; }
  n.hidden = false;
  const pct = u.progress == null ? "" : ` ${Math.round(u.progress * 100)}%`;
  if (u.state === "downloading" || u.state === "installing") {
    n.innerHTML = `<span class="spinner"></span><span>${u.state === "installing" ? "Installing" : `Downloading${pct}`} Kofra Desktop ${esc(u.version)}. Kofra restarts when it's done.</span>`;
    return;
  }
  const failed = u.state === "failed";
  n.innerHTML = `${icon(failed ? "triangle-alert" : "download")}<span>${failed ? esc(u.message) : `Kofra Desktop ${esc(u.version)} is ready to install.`}</span>
    <button class="btn primary" id="self-update-go">${icon("refresh-cw")} ${failed ? "Try again" : "Restart to update"}</button>`;
  $("#self-update-go").onclick = () => {
    renderSelfUpdate({ ...u, state: "downloading", progress: null });
    invoke("self_update_install").catch(() => {}); // failures arrive as a "failed" event
  };
}

/* ---------------- routing ---------------- */

const history = [];
let current = "";

/* Only addresses this app builds are followed: plain path characters and percent-encoded query values, and app names
   in the form the store gives them. Anything else goes back home. */
const SAFE_HASH = /^#\/[A-Za-z0-9\-._~!$'()*+,;=:@/?&%]*$/;
const SAFE_SLUG = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

async function route() {
  const hash = location.hash || "#/";
  if (!SAFE_HASH.test(hash)) { location.replace("#/"); return; }
  if (current && current !== hash && history.at(-1) !== hash) history.push(current);
  current = hash;
  $("#back").disabled = history.length === 0;

  const [path, query = ""] = hash.slice(1).split("?");
  const params = new URLSearchParams(query);
  const parts = path.split("/").filter(Boolean);
  const nav = parts[0] === "app" || parts[0] === "search" ? "" : parts[0] ?? "home";
  document.querySelectorAll("[data-nav]").forEach((a) => a.classList.toggle("active", a.dataset.nav === (nav || "")));
  $("#suggest").hidden = true;
  if (parts[0] !== "search") $("#search-input").value = "";

  page.classList.remove("wide");
  page.style.animation = "none";
  void page.offsetWidth;
  page.style.animation = "";
  $("#layer").scrollTop = 0;

  try {
    switch (parts[0]) {
      case undefined: await pages.home(page); break;
      case "apps": await pages.apps(page, params); break;
      case "top": await pages.top(page, params); break;
      case "categories": await pages.categories(page); break;
      case "search":
        $("#search-input").value = params.get("q") ?? "";
        await pages.search(page, params);
        break;
      case "app": {
        const slug = decodeURIComponent(parts[1] ?? "");
        if (!SAFE_SLUG.test(slug)) { location.replace("#/"); return; }
        await pages.detail(page, slug);
        break;
      }
      case "library": await pages.library(page, params); break;
      case "settings": pages.settings(page, { signIn, signOut, changeStore: showConnect }); break;
      default: location.hash = "#/";
    }
  } catch (e) {
    page.innerHTML = problem(e);
  }
}

window.addEventListener("hashchange", route);
document.addEventListener("click", (e) => {
  const m = document.querySelector(".account-menu[open]");
  if (m && !m.contains(e.target)) m.open = false;
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") document.querySelector(".account-menu[open]")?.removeAttribute("open");
});
$("#back").onclick = () => {
  const to = history.pop();
  if (to) {
    current = "";
    location.hash = to;
  }
};

// Cards and rows link with data-href; Get buttons install in place.
document.addEventListener("click", (e) => {
  const get = e.target.closest("[data-get]");
  if (get) {
    e.stopPropagation();
    const slug = get.dataset.get;
    const app = findApp(slug) ?? { slug, match: true };
    if (get.classList.contains("busy")) return;
    if (get.classList.contains("open")) openApp(slug, get.dataset.name);
    else if (get.classList.contains("done") || !app.match) location.hash = `#/app/${slug}`;
    else installApp(slug, get.dataset.name);
    return;
  }
  const action = e.target.closest("[data-action]");
  if (action?.dataset.action === "sign-in") return signIn();
  if (action?.dataset.action === "retry") { state.apps = null; return route(); }
  const link = e.target.closest("[data-href]");
  if (link && !e.target.closest("a, button, select, textarea, input")) location.hash = link.dataset.href;
});
// The search hint follows the keyboard: ⌘K on a Mac, Ctrl K elsewhere.
if (/mac/i.test(navigator.userAgentData?.platform || navigator.platform || "")) $("#search-key").textContent = "⌘K";

document.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && e.target.matches?.("[data-href]")) location.hash = e.target.dataset.href;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); $("#search-input").focus(); $("#search-input").select(); }
  if (e.key === "/" && !e.target.closest("input, textarea")) { e.preventDefault(); $("#search-input").focus(); }
  if (e.altKey && e.key === "ArrowLeft") $("#back").click();
});

/* ---------------- search ---------------- */

const input = $("#search-input");
const suggest = $("#suggest");
let picked = -1;

function suggestions() {
  const q = input.value.trim().toLowerCase();
  if (!q || !state.apps) { suggest.hidden = true; return; }
  const hits = state.apps
    .map((a) => ({ a, s: a.name.toLowerCase().startsWith(q) ? 3 : a.name.toLowerCase().includes(q) ? 2 : `${a.summary} ${a.publisher} ${a.category}`.toLowerCase().includes(q) ? 1 : 0 }))
    .filter((x) => x.s)
    .sort((x, y) => y.s - x.s)
    .slice(0, 6);
  picked = -1;
  suggest.innerHTML = `${hits.map(({ a }) => `<div class="suggest-item" data-href="#/app/${esc(a.slug)}">${appIcon(a)}<div><b>${esc(a.name)}</b><small>${esc(a.publisher ?? typeOf(a.type).label)}</small></div></div>`).join("")}
    <div class="suggest-all" data-href="#/search?q=${encodeURIComponent(input.value.trim())}">${icon("search")} See all results for “${esc(input.value.trim())}”</div>`;
  suggest.hidden = false;
}

let debounce;
input.addEventListener("input", () => {
  clearTimeout(debounce);
  debounce = setTimeout(async () => { await catalogue().catch(() => {}); suggestions(); }, 120);
});
input.addEventListener("focus", () => input.value.trim() && suggestions());
input.addEventListener("blur", () => setTimeout(() => (suggest.hidden = true), 150));
input.addEventListener("keydown", (e) => {
  const items = [...suggest.querySelectorAll("[data-href]")];
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    picked = Math.max(-1, Math.min(items.length - 1, picked + (e.key === "ArrowDown" ? 1 : -1)));
    items.forEach((el, i) => el.setAttribute("aria-selected", i === picked));
  } else if (e.key === "Enter") {
    const q = input.value.trim();
    if (picked >= 0) location.hash = items[picked].dataset.href;
    else if (q) location.hash = `#/search?q=${encodeURIComponent(q)}`;
    suggest.hidden = true;
    input.blur();
  } else if (e.key === "Escape") {
    suggest.hidden = true;
    input.blur();
  }
});
suggest.addEventListener("mousedown", (e) => {
  const item = e.target.closest("[data-href]");
  if (item) { e.preventDefault(); location.hash = item.dataset.href; suggest.hidden = true; input.blur(); }
});

/* ---------------- account ---------------- */

/** Publishing happens on the store's website; the rail's button opens it there. */
function renderPublish() {
  const { mode, user, storeUrl } = state.boot;
  const publisher = user && user.role !== "member";
  const btn = $("#rail-publish");
  btn.hidden = mode !== "store";
  btn.title = publisher ? "Your apps, on the store's website" : "Publish an app, on the store's website";
  btn.onclick = () => invoke("open_external", { url: `${storeUrl}${publisher ? "/my-apps" : "/developer-access"}` });
}

function renderAccount() {
  renderPublish();
  const box = $("#account");
  const { mode, user } = state.boot;
  if (mode === "samples") {
    box.innerHTML = `<button class="btn subtle" id="acc-connect">${icon("link")} Connect a store</button>`;
    $("#acc-connect").onclick = showConnect;
  } else if (user) {
    // Admin and review work stays on the website: admins and reviewers get a link to the console, nothing more.
    box.innerHTML = `<details class="account-menu">
      <summary class="account-btn" title="${esc(user.email)}">${avatar(user.name || user.email)}<span>${esc(user.name || user.email)}</span>${icon("chevron-down")}</summary>
      <div class="menu" role="menu">
        <div class="menu-who"><b>${esc(user.name || user.email)}</b><small>${esc(user.email)}</small></div>
        <a href="#/settings" role="menuitem">${icon("settings")}<span>Settings</span></a>
        ${user.console ? `<button type="button" role="menuitem" id="acc-console">${icon("gauge")}<span>Open console</span>${icon("external-link")}</button>` : ""}
        <button type="button" role="menuitem" id="acc-out">${icon("log-out")}<span>Sign out</span></button>
      </div>
    </details>`;
    const menu = box.querySelector("details");
    menu.querySelectorAll("a, button").forEach((el) => el.addEventListener("click", () => (menu.open = false)));
    $("#acc-console")?.addEventListener("click", () => invoke("open_external", { url: `${state.boot.storeUrl}/console` }));
    $("#acc-out").onclick = signOut;
  } else {
    box.innerHTML = `<button class="btn" id="acc-in">${icon("log-in")} Sign in</button>`;
    $("#acc-in").onclick = signIn;
  }
}

async function afterAccountChange(boot) {
  state.boot = boot;
  state.apps = null;
  renderAccount();
  renderNotice();
  route();
}

function signIn() {
  if (state.boot.mode !== "store") return showConnect();
  let polling = null;
  const m = modal(`
    <h2>Sign in to ${esc(state.store?.name ?? "your store")}</h2>
    <p>Kofra opens your browser so you can sign in the way you usually do, including single sign-on. You'll see a code there to check.</p>
    <button class="btn primary lg block" id="browser">${icon("external-link")} Sign in with your browser</button>
    <div id="waiting" hidden></div>
    <div class="or">or use a password</div>
    <form id="pw" class="field" style="gap:10px">
      <input class="input" name="username" placeholder="Email or username" autocomplete="username" required>
      <input class="input" name="password" type="password" placeholder="Password" autocomplete="current-password" required>
      <div class="error-text" id="pw-err" hidden></div>
      <div class="foot" style="margin-top:4px"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary">Sign in</button></div>
    </form>`, { onClose: () => clearTimeout(polling) });

  m.el.querySelector("#browser").onclick = async (e) => {
    e.currentTarget.disabled = true;
    const waiting = m.el.querySelector("#waiting");
    try {
      const d = await invoke("sign_in_browser");
      waiting.hidden = false;
      waiting.innerHTML = `<p class="muted" style="margin:14px 0 4px">Check that your browser shows this code, then approve it there.</p>
        <div class="code">${esc(d.userCode)}</div>
        <p class="faint small" style="text-align:center;margin:0"><span class="spinner"></span> Waiting for your browser… <a href="#" id="reopen">Open the page again</a></p>`;
      waiting.querySelector("#reopen").onclick = (ev) => { ev.preventDefault(); invoke("open_external", { url: d.verificationUrl }); };
      const deadline = Date.now() + d.expiresIn * 1000;
      const poll = async () => {
        if (!document.contains(m.el)) return;
        if (Date.now() > deadline) { waiting.innerHTML = `<p class="error-text">The code ran out. Try again.</p>`; return; }
        try {
          const r = await invoke("sign_in_poll", { deviceCode: d.deviceCode });
          if (r.status === "approved") {
            m.close();
            toast("ok", "Signed in", r.boot.user?.email ?? "");
            return afterAccountChange(r.boot);
          }
          if (r.status === "denied" || r.status === "expired") {
            waiting.innerHTML = `<p class="error-text">${r.status === "denied" ? "The sign-in was turned down in the browser." : "The code ran out. Try again."}</p>`;
            m.el.querySelector("#browser").disabled = false;
            return;
          }
        } catch { /* keep waiting through a network blip */ }
        polling = setTimeout(poll, d.interval * 1000);
      };
      polling = setTimeout(poll, d.interval * 1000);
    } catch (err) {
      waiting.hidden = false;
      waiting.innerHTML = `<p class="error-text">${esc(String(err))}</p>`;
      e.currentTarget.disabled = false;
    }
  };

  m.el.querySelector("#pw").onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(e.target);
    const err = m.el.querySelector("#pw-err");
    const btn = e.target.querySelector("button.primary");
    btn.disabled = true;
    err.hidden = true;
    try {
      const boot = await invoke("sign_in", { username: f.get("username"), password: f.get("password") });
      m.close();
      toast("ok", "Signed in", boot.user?.email ?? "");
      afterAccountChange(boot);
    } catch (ex) {
      err.textContent = String(ex);
      err.hidden = false;
      btn.disabled = false;
    }
  };
}

async function signOut() {
  const boot = await invoke("sign_out");
  toast("info", "Signed out");
  afterAccountChange(boot);
}

/* ---------------- connect screen ---------------- */

function showConnect() {
  const c = $("#connect");
  const { recent, storeUrl, mode } = state.boot;
  c.innerHTML = `<div class="connect-card">
    <img class="logo" src="brand/kofra-icon.svg" alt="">
    <h1>Welcome to Kofra</h1>
    <p>Connect to your organisation's app store to browse, install and update its apps.</p>
    <form id="connect-form">
      <div class="field"><label for="url">Store address</label>
        <input class="input" id="url" name="url" placeholder="https://apps.example.com" value="${esc(storeUrl ?? "")}" autocomplete="url" spellcheck="false" required></div>
      <div class="error-text" id="connect-err" hidden></div>
      <button class="btn primary lg block">${icon("arrow-right")} Connect</button>
    </form>
    ${recent?.length ? `<div class="recent"><small>Recent stores</small>${recent.map((r) => `
      <button class="recent-item" data-url="${esc(r.url)}"><span class="ri">${icon("store")}</span><div><b>${esc(r.name)}</b><small>${esc(r.url)}</small></div></button>`).join("")}</div>` : ""}
    <div class="or">or</div>
    <button class="btn block" id="samples">${icon("sparkles")} Explore sample apps</button>
    ${mode !== "connect" ? `<button class="btn subtle block" id="cancel" style="margin-top:8px">Cancel</button>` : ""}
  </div>`;
  c.hidden = false;
  $("#app").hidden = mode === "connect";

  const go = async (url) => {
    const err = $("#connect-err");
    const btn = c.querySelector("#connect-form button");
    err.hidden = true;
    btn.disabled = true;
    btn.innerHTML = `<span class="spinner"></span> Connecting…`;
    try {
      state.boot = await invoke("connect", { url });
      history.length = 0;
      current = "";
      location.hash = "#/";
      await enterStore();
    } catch (e) {
      err.textContent = String(e);
      err.hidden = false;
      btn.disabled = false;
      btn.innerHTML = `${icon("arrow-right")} Connect`;
    }
  };
  c.querySelector("#connect-form").onsubmit = (e) => { e.preventDefault(); go(c.querySelector("#url").value); };
  c.querySelectorAll("[data-url]").forEach((b) => (b.onclick = () => go(b.dataset.url)));
  c.querySelector("#samples").onclick = async () => {
    state.boot = await invoke("use_samples");
    history.length = 0;
    current = "";
    location.hash = "#/";
    await enterStore();
  };
  c.querySelector("#cancel")?.addEventListener("click", () => { c.hidden = true; $("#app").hidden = false; });
  setTimeout(() => c.querySelector("#url").focus(), 50);
}

start().catch((e) => {
  document.body.innerHTML = `<div style="padding:40px;font-family:sans-serif">${esc(String(e))}</div>`;
});
