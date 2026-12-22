"use strict";
/*
 * Signing in to a Kofra store. No VS Code APIs in here, so it can be tested on its own.
 *
 * The store hands out a read-only API token for the person who signs in, so nobody has to make and paste
 * one by hand:
 * - with a username and password (local accounts and LDAP / Active Directory): POST /api/v1/auth/token
 * - in the browser, for single sign-on or anything else: the store gives a short code, the person approves it
 *   at <store>/connect, and the extension collects the token.
 */
const { normalizeServer, StoreError } = require("./gallery.js");

async function call(fetchImpl, base, path, { method = "GET", body, token } = {}) {
  let res;
  try {
    res = await fetchImpl(`${base}${path}`, {
      method,
      headers: { accept: "application/json", ...(body ? { "content-type": "application/json" } : {}), ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (err) {
    throw new StoreError(`Couldn't reach ${base}: ${err.cause?.code ?? err.message}`, 0);
  }
  let data = null;
  try { data = await res.json(); } catch { /* not JSON */ }
  return { status: res.status, ok: res.ok, data };
}

// The store answers errors as problem details: { title, status, detail }.
const messageOf = (r, fallback) => (typeof r.data?.detail === "string" && r.data.detail ? r.data.detail : fallback);

/**
 * What the store says about itself and how people sign in to it. Throws a readable error when the address
 * isn't a Kofra store.
 * Returns { server, name, tagline, logoUrl, brand, requireSignIn, methods: { password, ldap, oidc } }, where brand is the store's
 * primary colour (#RRGGBB) or null.
 */
async function storeInfo(server, { fetchImpl = fetch } = {}) {
  const base = normalizeServer(server);
  const store = await call(fetchImpl, base, "/api/v1/store");
  if (store.status === 503) throw new StoreError("The store isn't set up yet. Finish its first-run setup in the browser, then connect.", 503);
  if (!store.ok || typeof store.data?.name !== "string") throw new StoreError(`${base} doesn't look like a Kofra store.`, store.status);
  const methods = await call(fetchImpl, base, "/api/v1/auth/methods");
  const m = methods.ok ? methods.data ?? {} : {};
  const logo = store.data.logo?.url;
  return {
    server: base,
    name: store.data.name,
    tagline: store.data.tagline ?? null,
    logoUrl: typeof logo === "string" ? (/^https?:/.test(logo) ? logo : new URL(logo, base + "/").toString()) : null,
    brand: typeof store.data.theme?.colors?.primary === "string" && /^#[0-9a-f]{6}$/i.test(store.data.theme.colors.primary) ? store.data.theme.colors.primary : null,
    requireSignIn: !!store.data.requireSignIn,
    methods: { password: m.password !== false, ldap: m.ldap?.label ?? null, oidc: m.oidc?.label ?? null },
  };
}

/** Signs in with a username and password. Resolves to { token, tokenId, expiresAt, user }. */
async function signInWithPassword(server, { username, password, client }, { fetchImpl = fetch } = {}) {
  const base = normalizeServer(server);
  const r = await call(fetchImpl, base, "/api/v1/auth/token", { method: "POST", body: { username, password, client } });
  if (r.status === 201 && r.data?.token) return r.data;
  if (r.status === 401) throw new StoreError("Wrong username or password.", 401);
  if (r.status === 429) throw new StoreError(messageOf(r, "Too many sign-in attempts. Try again in a few minutes."), 429);
  if (r.status === 404) throw new StoreError("This store is too old for signing in from VS Code. Update it, or use an API token.", 404);
  throw new StoreError(messageOf(r, `The store answered with an error (${r.status}).`), r.status);
}

/** Starts a browser sign-in. Resolves to { deviceCode, userCode, verificationUrl, interval, expiresIn }. */
async function startBrowserSignIn(server, { client }, { fetchImpl = fetch } = {}) {
  const base = normalizeServer(server);
  const r = await call(fetchImpl, base, "/api/v1/auth/device", { method: "POST", body: { client } });
  if (r.status === 404) throw new StoreError("This store is too old for signing in from VS Code. Update it, or use an API token.", 404);
  if (r.status !== 201 || !r.data?.deviceCode) throw new StoreError(messageOf(r, `The store answered with an error (${r.status}).`), r.status);
  const d = r.data;
  return {
    deviceCode: d.deviceCode, userCode: d.userCode, interval: Math.max(1, Number(d.interval) || 3), expiresIn: Number(d.expiresIn) || 600,
    verificationUrl: `${base}${d.verificationPath || "/connect"}?code=${encodeURIComponent(d.userCode)}`,
  };
}

/**
 * Waits until the person approves or denies the browser sign-in, it expires, or `cancelled()` says to stop.
 * Resolves to { token, tokenId, expiresAt, user }, or null when cancelled.
 */
async function waitForBrowserSignIn(server, start, { fetchImpl = fetch, cancelled = () => false, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), now = Date.now } = {}) {
  const base = normalizeServer(server);
  const until = now() + start.expiresIn * 1000;
  let interval = start.interval;
  while (now() < until) {
    await sleep(interval * 1000);
    if (cancelled()) return null;
    let r;
    try {
      r = await call(fetchImpl, base, "/api/v1/auth/device/token", { method: "POST", body: { deviceCode: start.deviceCode } });
    } catch {
      interval = Math.min(interval * 2, 30); // the network hiccuped: keep waiting, a little slower
      continue;
    }
    const s = r.data?.status;
    if (s === "approved" && r.data.token) return r.data;
    if (s === "denied") throw new StoreError("The sign-in was denied in the browser.", 403);
    if (s === "expired") throw new StoreError("The sign-in code expired. Start again.", 410);
    if (r.status === 429) interval = Math.min(interval * 2, 30);
    else if (!r.ok) throw new StoreError(messageOf(r, `The store answered with an error (${r.status}).`), r.status);
  }
  throw new StoreError("The sign-in code expired. Start again.", 410);
}

/** Who a token belongs to, or null when the store no longer accepts it. */
async function whoAmI(server, token, { fetchImpl = fetch } = {}) {
  const r = await call(fetchImpl, normalizeServer(server), "/api/v1/me", { token });
  if (r.status === 401) return null;
  if (!r.ok) throw new StoreError(messageOf(r, `The store answered with an error (${r.status}).`), r.status);
  return r.data?.user ?? null;
}

/** Deletes the token on the store. Best effort: signing out locally must work even when the store can't be reached. */
async function signOut(server, token, { fetchImpl = fetch } = {}) {
  if (!token) return false;
  try {
    const r = await call(fetchImpl, normalizeServer(server), "/api/v1/tokens/current", { method: "DELETE", token });
    return r.ok;
  } catch { return false; }
}

module.exports = { storeInfo, signInWithPassword, startBrowserSignIn, waitForBrowserSignIn, whoAmI, signOut };
