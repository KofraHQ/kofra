"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { compareVersions, downloadVsix, listExtensions, normalizeServer, satisfiesEngine, statusOf } = require("../src/gallery.js");

test("addresses are cleaned up, and nonsense is explained", () => {
  assert.equal(normalizeServer(" https://apps.example.com/ "), "https://apps.example.com");
  assert.equal(normalizeServer("http://127.0.0.1:8099"), "http://127.0.0.1:8099");
  assert.equal(normalizeServer("https://example.com/kofra/"), "https://example.com/kofra");
  assert.throws(() => normalizeServer("apps.example.com"), /web address/);
  assert.throws(() => normalizeServer("ftp://apps.example.com"), /https/);
});

test("versions compare by number, not by text", () => {
  assert.ok(compareVersions("1.10.0", "1.9.9") > 0);
  assert.ok(compareVersions("2.0", "2.0.0") === 0);
  assert.ok(compareVersions("0.9.0", "1.0.0") < 0);
  assert.equal(compareVersions("junk", "1.0.0"), 0);
});

test("engine ranges decide whether this VS Code can run an extension", () => {
  assert.equal(satisfiesEngine("^1.80.0", "1.95.3"), true);
  assert.equal(satisfiesEngine("^1.80.0", "1.79.2"), false);
  assert.equal(satisfiesEngine("^1.80.0", "2.0.0"), false);
  assert.equal(satisfiesEngine(">=1.90.0", "1.95.0"), true);
  assert.equal(satisfiesEngine(">=1.99.0", "1.95.0"), false);
  assert.equal(satisfiesEngine("~1.85.0", "1.85.9"), true);
  assert.equal(satisfiesEngine("~1.85.0", "1.86.0"), false);
  assert.equal(satisfiesEngine("*", "1.0.0"), true);
  assert.equal(satisfiesEngine(undefined, "1.0.0"), true);
  assert.equal(satisfiesEngine("some future syntax", "1.0.0"), true);
});

test("status says what to offer", () => {
  assert.equal(statusOf({ version: "1.2.0" }, undefined), "notInstalled");
  assert.equal(statusOf({ version: "1.2.0" }, "1.2.0"), "upToDate");
  assert.equal(statusOf({ version: "1.2.0" }, "1.3.0"), "upToDate");
  assert.equal(statusOf({ version: "1.2.0" }, "1.1.9"), "updateAvailable");
});

const ext = (over = {}) => ({
  publisher: { publisherName: "Acme" }, extensionName: "tool", displayName: "Tool", shortDescription: "Does things",
  statistics: [{ statisticName: "install", value: 7 }, { statisticName: "averagerating", value: 4.5 }],
  versions: [
    { version: "2.0.0", properties: [{ key: "Microsoft.VisualStudio.Code.Engine", value: "^1.99.0" }], files: [{ assetType: "Microsoft.VisualStudio.Services.VSIXPackage", source: "http://wrong.internal:8080/vscode/t/kfr_SECRET/asset/Acme/tool/2.0.0/Microsoft.VisualStudio.Services.VSIXPackage" }] },
    { version: "1.5.0", properties: [{ key: "Microsoft.VisualStudio.Code.Engine", value: "^1.80.0" }], files: [{ assetType: "Microsoft.VisualStudio.Services.VSIXPackage", source: "http://wrong.internal:8080/vscode/asset/Acme/tool/1.5.0/Microsoft.VisualStudio.Services.VSIXPackage" }] },
  ],
  ...over,
});
const reply = (status, body) => async () => ({ ok: status < 400, status, json: async () => body, arrayBuffer: async () => Buffer.from("vsix-bytes") });

test("lists extensions, picking the newest version this VS Code can run, and rebuilding download addresses", async () => {
  let seen;
  const fetchImpl = async (url, init) => { seen = { url, init }; return reply(200, { results: [{ extensions: [ext()] }] })(); };
  const [e] = await listExtensions({ server: "https://apps.example.com/", token: "kfr_abc", vscodeVersion: "1.90.0", fetchImpl });
  assert.equal(seen.url, "https://apps.example.com/vscode/gallery/extensionquery");
  assert.equal(seen.init.headers.authorization, "Bearer kfr_abc");
  assert.equal(JSON.parse(seen.init.body).filters[0].criteria.length, 0);
  assert.deepEqual({ id: e.id, version: e.version, installs: e.installs, rating: e.rating, incompatible: e.incompatible },
    { id: "Acme.tool", version: "1.5.0", installs: 7, rating: 4.5, incompatible: false });
  assert.equal(e.downloadUrl, "https://apps.example.com/vscode/asset/Acme/tool/1.5.0/Microsoft.VisualStudio.Services.VSIXPackage");

  // The token never travels in the download address; it's sent as a header.
  const [n] = await listExtensions({ server: "https://apps.example.com", vscodeVersion: "1.99.5", fetchImpl });
  assert.equal(n.version, "2.0.0");
  assert.ok(!n.downloadUrl.includes("kfr_SECRET"));
  assert.equal(n.downloadUrl, "https://apps.example.com/vscode/asset/Acme/tool/2.0.0/Microsoft.VisualStudio.Services.VSIXPackage");
});

test("an extension this VS Code is too old for is listed but marked", async () => {
  const [e] = await listExtensions({ server: "https://s.example.com", vscodeVersion: "1.50.0", fetchImpl: reply(200, { results: [{ extensions: [ext()] }] }) });
  assert.equal(e.incompatible, true);
});

test("search text goes to the store", async () => {
  let body;
  await listExtensions({ server: "https://s.example.com", text: "modbus", vscodeVersion: "1.90.0", fetchImpl: async (_u, i) => { body = JSON.parse(i.body); return reply(200, { results: [{ extensions: [] }] })(); } });
  assert.deepEqual(body.filters[0].criteria, [{ filterType: 10, value: "modbus" }]);
});

test("problems are explained in plain words", async () => {
  const ask = (fetchImpl) => listExtensions({ server: "https://s.example.com", vscodeVersion: "1.90.0", fetchImpl });
  await assert.rejects(ask(reply(401, {})), /read-only API token/);
  await assert.rejects(ask(reply(403, {})), /new read-only token/);
  await assert.rejects(ask(reply(404, {})), /doesn't look like a Kofra store/);
  await assert.rejects(ask(reply(200, { hello: "world" })), /didn't answer like a Kofra store/);
  await assert.rejects(ask(async () => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ENOTFOUND" } }); }), /Couldn't reach .*ENOTFOUND/);
});

test("downloads send the token as a header and fail clearly", async () => {
  let auth;
  const buf = await downloadVsix({ url: "https://s.example.com/x", token: "kfr_t", fetchImpl: async (_u, i) => { auth = i.headers.authorization; return reply(200, {})(); } });
  assert.equal(buf.toString(), "vsix-bytes");
  assert.equal(auth, "Bearer kfr_t");
  await assert.rejects(downloadVsix({ url: "https://s.example.com/x", fetchImpl: reply(404, {}) }), /no longer offers/);
});
