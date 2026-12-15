"use strict";
/* Talking to a Kofra store's extension gallery. No VS Code APIs in here, so it can be tested on its own. */

const T_VSIX = "Microsoft.VisualStudio.Services.VSIXPackage";

/** "https://apps.example.com/" -> "https://apps.example.com". Throws a readable error for anything that isn't a web address. */
function normalizeServer(input) {
  let u;
  try { u = new URL(String(input).trim()); } catch { throw new Error("That isn't a web address. Use something like https://apps.example.com"); }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new Error("The address must start with https:// (or http:// for a test store)");
  return u.origin + u.pathname.replace(/\/+$/, "");
}

function parseVersion(v) {
  const m = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(String(v).trim());
  return m ? [Number(m[1]), Number(m[2] ?? 0), Number(m[3] ?? 0)] : null;
}

/** <0, 0, >0 like a sort comparator. Pre-release tags are ignored; unparseable versions compare equal. */
function compareVersions(a, b) {
  const x = parseVersion(a), y = parseVersion(b);
  if (!x || !y) return 0;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

/** Whether a VS Code version satisfies an extension's `engines.vscode`. Understands *, ^, ~, >=, > and exact; anything else is allowed. */
function satisfiesEngine(range, vscodeVersion) {
  const r = String(range ?? "*").trim();
  if (!r || r === "*" || r === "x") return true;
  const m = /^(\^|~|>=|>|<=|<|=)?\s*(\d+(?:\.\d+){0,2})/.exec(r);
  if (!m) return true;
  const op = m[1] ?? "=", base = m[2];
  const c = compareVersions(vscodeVersion, base);
  const need = parseVersion(base), have = parseVersion(vscodeVersion);
  if (!need || !have) return true;
  if (op === ">=") return c >= 0;
  if (op === ">") return c > 0;
  if (op === "<=") return c <= 0;
  if (op === "<") return c < 0;
  if (op === "^") return c >= 0 && (need[0] > 0 ? have[0] === need[0] : have[1] === need[1]);
  if (op === "~") return c >= 0 && have[0] === need[0] && have[1] === need[1];
  return c === 0;
}

const headers = (token) => ({ accept: "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) });

class StoreError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

function explain(status, server) {
  if (status === 401) return "The store wants you to sign in. Add a read-only API token (Account → API tokens in the store).";
  if (status === 403) return "The store refused this token. Make a new read-only token.";
  if (status === 404) return `${server} doesn't look like a Kofra store (no extension gallery found there).`;
  if (status === 503) return "The store isn't set up yet.";
  return `The store answered with an error (${status}).`;
}

/**
 * Lists the store's extensions, each with the newest version this VS Code can run.
 * Returns [{ id, publisher, name, displayName, description, version, engine, installs, rating, downloadUrl, tooManyForThisVsCode }].
 */
async function listExtensions({ server, token, text, vscodeVersion, fetchImpl = fetch, pageSize = 100 }) {
  const base = normalizeServer(server);
  const body = { filters: [{ criteria: text ? [{ filterType: 10, value: text }] : [], pageNumber: 1, pageSize, sortBy: 0, sortOrder: 0 }], flags: 914 };
  let res;
  try {
    res = await fetchImpl(`${base}/vscode/gallery/extensionquery`, { method: "POST", headers: { ...headers(token), "content-type": "application/json" }, body: JSON.stringify(body) });
  } catch (err) {
    throw new StoreError(`Couldn't reach ${base}: ${err.cause?.code ?? err.message}`, 0);
  }
  if (!res.ok) throw new StoreError(explain(res.status, base), res.status);
  let data;
  try { data = await res.json(); } catch { throw new StoreError(`${base} didn't answer like a Kofra store.`, res.status); }
  const found = data?.results?.[0]?.extensions;
  if (!Array.isArray(found)) throw new StoreError(`${base} didn't answer like a Kofra store.`, res.status);
  const origin = new URL(base).origin;
  const out = [];
  for (const e of found) {
    const versions = Array.isArray(e.versions) ? e.versions : [];
    const pick = versions.find((v) => satisfiesEngine(v.properties?.find((p) => p.key === "Microsoft.VisualStudio.Code.Engine")?.value, vscodeVersion));
    const stat = (n) => e.statistics?.find((s) => s.statisticName === n)?.value;
    const shown = pick ?? versions[0];
    if (!shown) continue;
    const file = shown.files?.find((f) => f.assetType === T_VSIX)?.source ?? `${shown.assetUri}/${T_VSIX}`;
    // The store may not know its own public address (behind a proxy), so keep the path and use the address we were given.
    let downloadUrl;
    try { const u = new URL(file); downloadUrl = origin + u.pathname.replace(/^\/vscode\/t\/[^/]+/, "/vscode") + u.search; } catch { downloadUrl = file; }
    out.push({
      id: `${e.publisher?.publisherName}.${e.extensionName}`, publisher: e.publisher?.publisherName ?? "", name: e.extensionName,
      displayName: e.displayName || e.extensionName, description: e.shortDescription ?? "", version: shown.version,
      engine: shown.properties?.find((p) => p.key === "Microsoft.VisualStudio.Code.Engine")?.value ?? "*",
      installs: stat("install") ?? 0, rating: stat("averagerating") ?? null, downloadUrl, incompatible: !pick,
    });
  }
  return out;
}

/** "notInstalled" | "upToDate" | "updateAvailable" */
function statusOf(ext, installedVersion) {
  if (!installedVersion) return "notInstalled";
  return compareVersions(ext.version, installedVersion) > 0 ? "updateAvailable" : "upToDate";
}

async function downloadVsix({ url, token, fetchImpl = fetch }) {
  const res = await fetchImpl(url, { headers: headers(token) });
  if (!res.ok) throw new StoreError(res.status === 404 ? "The store no longer offers that version." : explain(res.status, url), res.status);
  return Buffer.from(await res.arrayBuffer());
}

module.exports = { normalizeServer, compareVersions, satisfiesEngine, listExtensions, statusOf, downloadVsix, StoreError };
