"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { storeInfo, signInWithPassword, startBrowserSignIn, waitForBrowserSignIn } = require("../src/account.js");

const json = (status, body) => async () => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const start = { deviceCode: "d".repeat(43), userCode: "BCDF-GHJK", interval: 1, expiresIn: 60 };
const noSleep = async () => {};

test("store details: name, logo made absolute under the store's path, and sign-in methods", async () => {
  const fetchImpl = async (url) => String(url).endsWith("/api/v1/store")
    ? json(200, { name: "Acme", tagline: null, requireSignIn: true, logo: { url: "/store/brand/logo?v=1" } })()
    : json(200, { password: true, ldap: { label: "AD" }, oidc: null })();
  const info = await storeInfo("https://h.example.com/store/", { fetchImpl });
  assert.deepEqual(info, {
    server: "https://h.example.com/store", name: "Acme", tagline: null, logoUrl: "https://h.example.com/store/brand/logo?v=1", brand: null,
    requireSignIn: true, methods: { password: true, ldap: "AD", oidc: null },
  });
});

test("store details carry the store's brand colour, and only a real colour", async () => {
  const withTheme = (primary) => async (url) => String(url).endsWith("/api/v1/store")
    ? json(200, { name: "Acme", theme: { colors: { primary } } })()
    : json(200, {})();
  assert.equal((await storeInfo("https://h.example.com", { fetchImpl: withTheme("#B45309") })).brand, "#B45309");
  assert.equal((await storeInfo("https://h.example.com", { fetchImpl: withTheme("red; background: url(x)") })).brand, null);
});

test("a store that isn't set up, or isn't a store, says so", async () => {
  await assert.rejects(storeInfo("https://h.example.com", { fetchImpl: json(503, {}) }), /isn't set up yet/);
  await assert.rejects(storeInfo("https://h.example.com", { fetchImpl: json(200, { hello: 1 }) }), /doesn't look like a Kofra store/);
});

test("password sign-in explains each failure", async () => {
  const go = (f) => signInWithPassword("https://h.example.com", { username: "a", password: randomUUID(), client: "VS Code" }, { fetchImpl: f });
  await assert.rejects(go(json(401, {})), /Wrong username or password/);
  await assert.rejects(go(json(429, { detail: "Too many sign-in attempts. Try again in a few minutes." })), /Too many/);
  await assert.rejects(go(json(404, {})), /too old/);
});

test("browser sign-in builds the approval address under the store's path", async () => {
  const s = await startBrowserSignIn("https://h.example.com/store", { client: "VS Code" }, { fetchImpl: json(201, { deviceCode: "x".repeat(43), userCode: "BCDF-GHJK", verificationPath: "/connect", interval: 3, expiresIn: 600 }) });
  assert.equal(s.verificationUrl, "https://h.example.com/store/connect?code=BCDF-GHJK");
});

test("waiting ends on approval, denial, expiry or cancel, and rides out network blips", async () => {
  let n = 0;
  const flaky = async () => { n++; if (n === 1) throw new TypeError("fetch failed"); return json(200, n < 3 ? { status: "pending" } : { status: "approved", token: "kfr_x", user: { email: "a@b" } })(); };
  assert.equal((await waitForBrowserSignIn("https://h.example.com", start, { fetchImpl: flaky, sleep: noSleep })).token, "kfr_x");
  await assert.rejects(waitForBrowserSignIn("https://h.example.com", start, { fetchImpl: json(200, { status: "denied" }), sleep: noSleep }), /denied/);
  await assert.rejects(waitForBrowserSignIn("https://h.example.com", start, { fetchImpl: json(200, { status: "expired" }), sleep: noSleep }), /expired/);
  assert.equal(await waitForBrowserSignIn("https://h.example.com", start, { fetchImpl: json(200, { status: "pending" }), sleep: noSleep, cancelled: () => true }), null);
  // Still pending when the code's time is up.
  let t = 0;
  await assert.rejects(waitForBrowserSignIn("https://h.example.com", start, { fetchImpl: json(200, { status: "pending" }), sleep: noSleep, now: () => (t += 20_000) }), /expired/);
});
