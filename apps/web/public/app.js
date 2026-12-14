import { ApiError, api, emptyState, esc, icon, sidebarHTML, toast, topbarHTML } from "/assets/ui.js";

/*
 * The signed-in shell: loads the store and the user, renders the sidebar and routes between
 * page modules in /assets/pages/. Each page exports render(view, ctx, params).
 */

const ROUTES = [
  [/^\/$/, "discover", "member"],
  [/^\/apps\/([a-z0-9-]+)$/, "app", "member"],
  [/^\/my-apps$/, "my-apps", "publisher"],
  [/^\/publish$/, "publish", "publisher"],
  [/^\/manage\/([a-z0-9-]+)$/, "manage", "publisher"],
  [/^\/admin$/, "admin-overview", "admin"],
  [/^\/admin\/review$/, "admin-review", "admin"],
  [/^\/admin\/users$/, "admin-users", "admin"],
  [/^\/admin\/settings$/, "admin-settings", "admin"],
  [/^\/account$/, "account", "member"],
];
const RANK = { member: 0, publisher: 1, admin: 2 };
const $ = (id) => document.getElementById(id);

const status = await api("/api/v1/setup/status");
if (status.setupRequired) {
  location.replace("/setup");
  await new Promise(() => {});
}

const store = await api("/api/v1/store");
const { user } = await api("/api/v1/auth/session");
if (!user && store.requireSignIn) {
  location.replace(`/login?next=${encodeURIComponent(location.pathname + location.search)}`);
  await new Promise(() => {});
}

const counts = {};
const ctx = {
  store,
  user,
  navigate,
  setTitle(t) { document.title = t ? `${t} · ${store.name}` : store.name; },
  setCrumbs(crumbs, opts) {
    $("topbar").innerHTML = topbarHTML(crumbs, { showPublish: user && user.role !== "member", ...opts });
  },
  async refreshCounts() {
    if (user?.role !== "admin") return;
    try {
      counts.review = (await api("/api/v1/releases?state=in_review")).items.length || null;
    } catch { /* not critical */ }
    renderSidebar();
  },
};

function renderSidebar() {
  $("sidebar").innerHTML = sidebarHTML({ storeName: store.name, path: location.pathname, user, counts });
  if (!user) $("sidebar").querySelector(".sidebar-foot").innerHTML = `<a class="btn btn-secondary btn-sm" style="width:100%" href="/login" >${icon("log-in")}<span>Sign in</span></a>`;
}

let current = 0;
async function route() {
  const ticket = ++current;
  const path = location.pathname;
  $("shell").removeAttribute("data-nav-open");
  renderSidebar();
  const hit = ROUTES.map(([re, mod, role]) => [path.match(re), mod, role]).find(([m]) => m);
  const view = $("view");
  if (!hit) return notFound(view);
  const [match, mod, role] = hit;
  if (RANK[user?.role ?? "member"] < RANK[role] || (!user && role !== "member")) {
    ctx.setCrumbs("Not allowed");
    view.innerHTML = emptyState("shield-check", "You don't have access to this page", "Ask a store admin if you need it.");
    return;
  }
  try {
    const page = await import(`/assets/pages/${mod}.js`);
    if (ticket !== current) return;
    view.replaceChildren();
    await page.render(view, ctx, match.slice(1));
    view.focus({ preventScroll: true });
  } catch (err) {
    if (ticket !== current) return;
    console.error(err);
    if (err instanceof ApiError && err.status === 404) return notFound(view);
    if (err instanceof ApiError && err.status === 401) return location.replace(`/login?next=${encodeURIComponent(path)}`);
    view.innerHTML = emptyState("triangle-alert", "This page couldn't load", esc(err.message));
  }
}

function notFound(view) {
  ctx.setCrumbs("Not found");
  ctx.setTitle("Not found");
  view.innerHTML = emptyState("search", "Page not found", "It may have moved, or the app was archived.", `<a class="btn btn-secondary" href="/" data-link>Back to Discover</a>`);
}

function navigate(href, { replace = false } = {}) {
  if (href === location.pathname + location.search && !replace) return;
  history[replace ? "replaceState" : "pushState"](null, "", href);
  window.scrollTo(0, 0);
  route();
}

document.addEventListener("click", (e) => {
  const shell = $("shell");
  if (e.target.closest('[data-action="nav"]')) return shell.toggleAttribute("data-nav-open");
  if (shell.hasAttribute("data-nav-open") && !e.target.closest(".sidebar")) shell.removeAttribute("data-nav-open");
  if (e.target.closest('[data-action="search"]')) return openSearch();
  const a = e.target.closest("a[data-link]");
  if (a && !e.metaKey && !e.ctrlKey && !e.shiftKey && a.origin === location.origin) {
    e.preventDefault();
    navigate(a.pathname + a.search);
    return;
  }
  // Whole table rows open the app, unless a button or link inside was clicked.
  const row = e.target.closest("tr[data-href]");
  if (row && !e.target.closest("a, button")) navigate(row.dataset.href);
});
document.addEventListener("click", (e) => {
  if (e.target.closest("a[data-download]")) setTimeout(() => toast("Download started"), 50);
});
window.addEventListener("popstate", route);

function openSearch() {
  if (location.pathname !== "/") navigate("/?focus=1");
  else document.getElementById("q")?.focus();
}
document.addEventListener("keydown", (e) => {
  if ((e.key === "k" && (e.metaKey || e.ctrlKey)) || (e.key === "/" && !["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName))) {
    e.preventDefault();
    openSearch();
  }
});

ctx.refreshCounts();
route();
