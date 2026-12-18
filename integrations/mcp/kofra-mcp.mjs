#!/usr/bin/env node
// Kofra MCP server: lets an AI assistant (Copilot, Cursor or any other MCP client) browse a Kofra
// store and publish releases to it, as you, with an API token.
//
//   KOFRA_URL=https://apps.example.com KOFRA_TOKEN=kfr_... node kofra-mcp.mjs
//
// It speaks MCP over stdio (one JSON-RPC message per line) and needs only Node.js 22 or later: no packages.
// Everything it does goes through the store's REST API, so the store's rules apply: the token's scope, who
// may manage an app, approval flows and scans. Logs go to stderr; stdout carries only protocol messages.
import { openAsBlob } from "node:fs";
import { stat } from "node:fs/promises";
import { basename, isAbsolute, resolve } from "node:path";
import { createInterface } from "node:readline";

// The release workflow writes the version in place of "dev" in the copy it attaches to each release.
const VERSION = "dev";
const PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const APP_TYPES = ["generic", "windows", "macos", "linux", "android", "ios", "vscode-extension", "python", "firmware", "web", "mcp-server", "browser-extension"];
const OS = ["windows", "macos", "linux", "android", "ios", "web", "firmware", "any"];
const ARCH = ["x64", "arm64", "x86", "armv7", "universal", "any"];
const MAX_FILES = 20;

const log = (...a) => process.stderr.write(`[kofra-mcp] ${a.join(" ")}\n`);

/** The store's address, checked once: http(s) only, no user name or password in it, no trailing slash. */
function storeUrl(raw) {
  if (!raw) return { error: "Set KOFRA_URL to your store's address, for example https://apps.example.com" };
  let u;
  try { u = new URL(raw.trim()); } catch { return { error: `KOFRA_URL isn't an address: ${raw}` }; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return { error: "KOFRA_URL must start with https:// (or http:// on your own network)" };
  if (u.username || u.password) return { error: "Leave the user name and password out of KOFRA_URL: the token signs you in" };
  let s = u.origin + u.pathname;
  while (s.endsWith("/")) s = s.slice(0, -1);
  return { url: s, insecure: u.protocol === "http:" && !["localhost", "127.0.0.1", "[::1]"].includes(u.hostname) };
}

const store = storeUrl(process.env.KOFRA_URL);
const token = process.env.KOFRA_TOKEN?.trim() ?? "";
if (store.error) log(store.error);
if (store.insecure) log("Warning: KOFRA_URL uses http://, so the token crosses the network unencrypted. Use https:// outside your own computer.");
if (!token) log("KOFRA_TOKEN isn't set: create one in the store under Account → API tokens.");
else if (!token.startsWith("kfr_")) log("KOFRA_TOKEN doesn't look like a Kofra API token (kfr_…).");

class ToolError extends Error {}

/** Calls the store. Problem details from the store become the error's message, as the store worded them. */
async function api(method, path, body) {
  if (store.error) throw new ToolError(store.error);
  if (!token) throw new ToolError("KOFRA_TOKEN isn't set. Create an API token in the store under Account → API tokens, then add it to this server's settings.");
  const headers = { authorization: `Bearer ${token}`, accept: "application/json", "user-agent": `kofra-mcp/${VERSION}` };
  let payload;
  if (body instanceof FormData) payload = body;
  else if (body !== undefined) { payload = JSON.stringify(body); headers["content-type"] = "application/json"; }
  let res;
  try {
    res = await fetch(store.url + path, { method, headers, body: payload, redirect: "error", signal: AbortSignal.timeout(10 * 60_000) });
  } catch (err) {
    throw new ToolError(`Couldn't reach the store at ${store.url}: ${err.cause?.message ?? err.message}`);
  }
  const text = await res.text();
  let data;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    const why = data && typeof data === "object" ? [data.title, typeof data.detail === "string" ? data.detail : data.detail ? JSON.stringify(data.detail) : ""].filter(Boolean).join(": ") : String(data ?? "").slice(0, 300);
    const hint = res.status === 401 ? " Check that KOFRA_TOKEN is right and hasn't expired or been revoked." : res.status === 403 ? " The token may be read-only, or you may not manage this app." : "";
    throw new ToolError(`The store said ${res.status}${why ? `: ${why}` : ""}.${hint}`);
  }
  return data;
}

const q = (params) => {
  const s = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== "" && v !== false).map(([k, v]) => [k, String(v)])).toString();
  return s ? `?${s}` : "";
};
const slugPath = (slug) => {
  if (typeof slug !== "string" || !/^[a-z0-9][a-z0-9-]{0,80}$/.test(slug)) throw new ToolError("slug: use the app's short name, lowercase letters, numbers and dashes");
  return encodeURIComponent(slug);
};
const appLink = (slug) => `${store.url}/apps/${encodeURIComponent(slug)}`;

/** A local file to upload: it must exist and be a regular file. Relative paths start from KOFRA_WORKDIR or the server's folder. */
async function localFile(p, what) {
  if (typeof p !== "string" || !p.trim()) throw new ToolError(`${what}: give a file path`);
  const full = isAbsolute(p) ? p : resolve(process.env.KOFRA_WORKDIR ?? process.cwd(), p);
  let s;
  try { s = await stat(full); } catch { throw new ToolError(`${what}: no file at ${full}`); }
  if (!s.isFile()) throw new ToolError(`${what}: ${full} isn't a file`);
  return { full, name: basename(full), size: s.size };
}

const STATE = { published: "published", in_review: "waiting for review", scanning: "being scanned", scan_failed: "failed the code scan", rejected: "rejected", yanked: "withdrawn", deprecated: "deprecated" };

/* ---------- the tools ---------- */

const TOOLS = [
  {
    name: "kofra_store_info",
    title: "Store details",
    description: "The Kofra store this server is connected to: its name, the app types it accepts and whether it needs sign-in. Call this first to check the connection.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async run() {
      const s = await api("GET", "/api/v1/store");
      return { text: `Connected to ${s.name} at ${store.url}. Accepts: ${(s.enabledAppTypes ?? []).join(", ") || "every app type"}.${s.requireSignIn ? " Everyone signs in to see apps." : ""}`, data: s };
    },
  },
  {
    name: "kofra_search_apps",
    title: "Search apps",
    description: "Search the store's apps by name, summary or publisher. Use mine=true to list the apps you can publish to, including ones with no release yet.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Words to look for. Leave out to list everything." },
        type: { type: "string", enum: APP_TYPES, description: "Only this app type." },
        mine: { type: "boolean", description: "Only the apps you own or manage." },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async run({ query, type, mine }) {
      const r = await api("GET", `/api/v1/apps${q({ q: query, type, mine: mine ? 1 : undefined })}`);
      const items = (r.items ?? []).map((a) => ({ slug: a.slug, name: a.name, type: a.type, summary: a.summary, version: a.version ?? null, url: appLink(a.slug) }));
      const lines = items.map((a) => `- ${a.name} (${a.slug}, ${a.type})${a.version ? ` ${a.version}` : ""}: ${a.summary ?? ""}`);
      return { text: items.length ? `${items.length} app${items.length === 1 ? "" : "s"}:\n${lines.join("\n")}` : "No apps match.", data: { items } };
    },
  },
  {
    name: "kofra_get_app",
    title: "App details",
    description: "One app's listing and its releases, with each release's state (published, waiting for review, scan failed…) and files.",
    inputSchema: { type: "object", properties: { slug: { type: "string", description: "The app's short name, as in its address." } }, required: ["slug"], additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async run({ slug }) {
      const a = await api("GET", `/api/v1/apps/${slugPath(slug)}`);
      const releases = (a.releases ?? []).map((r) => ({ id: r.id, version: r.version, channel: r.channel, state: r.state, files: (r.files ?? []).map((f) => f.fileName) }));
      const lines = releases.slice(0, 10).map((r) => `- ${r.version} (${r.channel}): ${STATE[r.state] ?? r.state}, ${r.files.length} file${r.files.length === 1 ? "" : "s"}`);
      return {
        text: `${a.name} (${a.slug}, ${a.type}): ${a.summary ?? ""}\n${appLink(a.slug)}\n${releases.length ? `Releases:\n${lines.join("\n")}` : "No releases yet."}`,
        data: { slug: a.slug, name: a.name, type: a.type, summary: a.summary, canManage: !!a.canManage, url: appLink(a.slug), releases },
      };
    },
  },
  {
    name: "kofra_create_app",
    title: "Create an app",
    description: "Create a new app listing that you own. It stays hidden until its first release is published. Needs a token with the publish scope.",
    inputSchema: {
      type: "object",
      properties: {
        slug: { type: "string", description: "Short name for the address: lowercase letters, numbers and dashes.", pattern: "^[a-z0-9][a-z0-9-]{0,80}$" },
        name: { type: "string", description: "The name people see.", maxLength: 80 },
        type: { type: "string", enum: APP_TYPES, description: "What kind of app it is." },
        summary: { type: "string", description: "One line on what it does.", maxLength: 140 },
        description: { type: "string", description: "A longer description, in Markdown.", maxLength: 10000 },
        category: { type: "string", maxLength: 40 },
        homepage: { type: "string", description: "An https:// address for the project, if it has one." },
      },
      required: ["slug", "name", "type", "summary"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async run(args) {
      slugPath(args.slug);
      const r = await api("POST", "/api/v1/apps", args);
      return { text: `Created ${args.name} (${r.slug}). Publish its first release with kofra_publish_release.\n${appLink(r.slug)}`, data: { ...r, url: appLink(r.slug) } };
    },
  },
  {
    name: "kofra_publish_release",
    title: "Publish a release",
    description: "Upload a new version of an app from files on this computer. The store detects each file's system and processor; the release then goes through the store's scan and approval steps, if it has them. Versions can't be replaced, so each upload needs a new version number.",
    inputSchema: {
      type: "object",
      properties: {
        slug: { type: "string", description: "The app's short name." },
        version: { type: "string", description: "Like 1.2.3 (letters, numbers, dots and dashes).", pattern: "^v?[0-9A-Za-z][0-9A-Za-z.+-]{0,63}$" },
        files: { type: "array", items: { type: "string" }, minItems: 1, maxItems: MAX_FILES, description: "Paths of the files to upload, such as installers or packages." },
        notes: { type: "string", description: "Release notes, in Markdown.", maxLength: 10000 },
        channel: { type: "string", description: "stable (the default), beta or another channel name.", pattern: "^[a-z][a-z0-9-]{0,20}$" },
        os: { type: "string", enum: OS, description: "Set the system for every file, instead of detecting it." },
        arch: { type: "string", enum: ARCH, description: "Set the processor for every file, instead of detecting it." },
        sourceZip: { type: "string", description: "Path of a .zip of the source code, for stores that scan source code." },
      },
      required: ["slug", "version", "files"],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async run({ slug, version, files, notes, channel, os, arch, sourceZip }) {
      const path = `/api/v1/apps/${slugPath(slug)}/releases`;
      if (!Array.isArray(files) || !files.length) throw new ToolError("files: give at least one file path");
      if (files.length > MAX_FILES) throw new ToolError(`files: at most ${MAX_FILES} at a time`);
      const v = String(version ?? "").trim().replace(/^v/, "");
      const local = [];
      for (const f of files) local.push(await localFile(f, "files"));
      const names = new Set();
      for (const f of local) {
        if (names.has(f.name)) throw new ToolError(`files: two files are named ${f.name}`);
        names.add(f.name);
      }
      const zip = sourceZip ? await localFile(sourceZip, "sourceZip") : undefined;
      // The store reads the fields before the files, so they go first.
      const form = new FormData();
      form.append("version", v);
      form.append("channel", channel ?? "stable");
      form.append("source", "mcp");
      if (notes) form.append("notes", notes);
      if (os) form.append("os", os);
      if (arch) form.append("arch", arch);
      if (zip) {
        form.append("sourceKind", "zip");
        form.append("sourceArchive", await openAsBlob(zip.full), zip.name);
      }
      for (const f of local) form.append("files", await openAsBlob(f.full), f.name);
      log(`Uploading ${local.length} file(s) to ${slug} ${v}`);
      const r = await api("POST", path, form);
      const state = STATE[r.state] ?? r.state;
      return {
        text: `${slug} ${r.version ?? v} is ${state}. Release id ${r.id}.\n${appLink(slug)}${r.state === "published" ? "" : "\nCheck on it later with kofra_release_status."}`,
        data: { id: r.id, version: r.version ?? v, state: r.state, url: appLink(slug) },
      };
    },
  },
  {
    name: "kofra_release_status",
    title: "Release status",
    description: "Where a release stands: its state, the approval steps and who decided what, and the reviewer's note if it was rejected.",
    inputSchema: { type: "object", properties: { releaseId: { type: "string", description: "The id kofra_publish_release returned." } }, required: ["releaseId"], additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async run({ releaseId }) {
      if (typeof releaseId !== "string" || !/^[0-9a-f-]{36}$/i.test(releaseId)) throw new ToolError("releaseId: use the id kofra_publish_release returned");
      const r = await api("GET", `/api/v1/releases/${encodeURIComponent(releaseId)}/approvals`);
      const steps = r.flow?.stages?.map((s, i) => `${i < r.stage ? "done" : i === r.stage && r.state === "in_review" ? "now" : "next"}: ${s.name}`) ?? [];
      const decisions = (r.decisions ?? []).map((d) => `${d.stageName ? `${d.stageName}: ` : ""}${d.decision} by ${d.by ?? "someone"}${d.comment ? ` ("${d.comment}")` : ""}`);
      return {
        text: [`The release is ${STATE[r.state] ?? r.state}.`, r.note ? `Reviewer's note: ${r.note}` : "", steps.length ? `Approval (${r.flow.name}):\n${steps.map((s) => `- ${s}`).join("\n")}` : "", decisions.length ? `Decisions:\n${decisions.map((d) => `- ${d}`).join("\n")}` : ""].filter(Boolean).join("\n"),
        data: r,
      };
    },
  },
];

/* ---------- the protocol ---------- */

const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");
const reply = (id, result) => send({ jsonrpc: "2.0", id, result });
const fail = (id, code, message) => send({ jsonrpc: "2.0", id, error: { code, message } });

async function handle(msg) {
  const { id, method, params } = msg;
  const isRequest = id !== undefined && id !== null;
  switch (method) {
    case "initialize": {
      const asked = params?.protocolVersion;
      return reply(id, {
        protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "kofra", title: "Kofra", version: VERSION },
        instructions: "Kofra is a self-hosted app store. Use these tools to look up apps and publish releases as the token's owner. Uploading a release can't be undone (versions can't be replaced), so confirm the version and files with the person first.",
      });
    }
    case "ping":
      return isRequest ? reply(id, {}) : undefined;
    case "tools/list":
      return reply(id, { tools: TOOLS.map(({ run, ...t }) => t) });
    case "tools/call": {
      const tool = TOOLS.find((t) => t.name === params?.name);
      if (!tool) return fail(id, -32602, `Unknown tool: ${params?.name}`);
      try {
        const out = await tool.run(params.arguments ?? {});
        return reply(id, { content: [{ type: "text", text: out.text }], structuredContent: out.data ?? undefined, isError: false });
      } catch (err) {
        if (!(err instanceof ToolError)) log(err.stack ?? err.message);
        return reply(id, { content: [{ type: "text", text: err instanceof ToolError ? err.message : `Something went wrong: ${err.message}` }], isError: true });
      }
    }
    default:
      if (method?.startsWith("notifications/")) return undefined;
      if (isRequest) return fail(id, -32601, `Method not found: ${method}`);
  }
}

const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on("line", (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return fail(null, -32700, "Parse error"); }
  if (Array.isArray(msg)) return fail(null, -32600, "Batches aren't supported");
  handle(msg).catch((err) => { log(err.stack ?? err.message); if (msg.id != null) fail(msg.id, -32603, "Internal error"); });
});
rl.on("close", () => process.exit(0));
log(`Kofra MCP server ${VERSION} ready${store.url ? ` for ${store.url}` : ""}`);
