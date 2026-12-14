import { ApiError, api, crateMark, esc, icon, isWideLogo, storeLogoHTML } from "/assets/ui.js";

const $ = (id) => document.getElementById(id);
const status = await api("/api/v1/setup/status");
if (status.setupRequired) location.replace("/setup");

const next = (() => {
  const n = new URLSearchParams(location.search).get("next") ?? "/";
  return n.startsWith("/") && !n.startsWith("//") ? n : "/";
})();

if ((await api("/api/v1/auth/session")).user) location.replace(next);

const [store, methods] = await Promise.all([api("/api/v1/store"), api("/api/v1/auth/methods")]);
document.title = `Sign in · ${store.name}`;
if (store.logo) { const l = document.createElement("link"); l.rel = "icon"; l.href = store.logo.url; document.head.append(l); }
$("store-name").textContent = store.name;
if (store.logo) {
  // Same rule as the sidebar: a wide logo stands in for the name.
  $("brand").innerHTML = storeLogoHTML(store.logo, store.name) + (isWideLogo(store.logo) ? "" : `<span>${esc(store.name)}</span>`);
  $("brand").classList.add("has-logo");
} else $("mark").innerHTML = crateMark;
$("lead").textContent = `Sign in to ${store.name} to browse and install apps.`;
if (methods.ldap) {
  $("user-label").textContent = `${methods.ldap.label} or email`;
  $("username").placeholder = "username or name@company.com";
  $("foot").textContent = `Use the same sign-in as your ${methods.ldap.label.toLowerCase()}.`;
}

$("form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.target;
  const msg = $("msg");
  msg.innerHTML = "";
  if (!form.username.value.trim() || !form.password.value) {
    msg.innerHTML = `<div class="alert alert-danger">${icon("triangle-alert")}<span>Enter your username and password.</span></div>`;
    return;
  }
  $("submit").disabled = true;
  $("submit").textContent = "Signing in…";
  try {
    await api("/api/v1/auth/login", { method: "POST", body: { username: form.username.value.trim(), password: form.password.value } });
    location.replace(next);
  } catch (err) {
    msg.innerHTML = `<div class="alert alert-danger">${icon("triangle-alert")}<span>${esc(err instanceof ApiError ? err.message : "Couldn't sign in. Try again.")}</span></div>`;
    form.password.value = "";
    form.password.focus();
    $("submit").disabled = false;
    $("submit").textContent = "Sign in";
  }
});
