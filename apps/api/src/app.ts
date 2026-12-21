import { type FileHandle, open } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import cookie from "@fastify/cookie";
import multipart from "@fastify/multipart";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";
import { aiRoutes } from "./ai.js";
import { announcementRoutes } from "./announcements.js";
import { auditRoutes, installAuditHooks } from "./audit.js";
import { authRoutes, installAuth } from "./auth.js";
import { clientSignInRoutes } from "./client-sign-in.js";
import { catalogueRoutes } from "./catalogue.js";
import { rolloutRoutes } from "./rollout.js";
import type { Config } from "./config.js";
import type { Db } from "./db.js";
import { mailRoutes } from "./mail.js";
import { approvalRoutes, isApprover } from "./approvals.js";
import { profileRoutes } from "./profile.js";
import { bannerRoutes } from "./banners.js";
import { developerRoutes } from "./developers.js";
import { networkRoutes } from "./netcheck.js";
import { scanRoutes, startScanTimer } from "./scan.js";
import { importRoutes, startImportWatch } from "./folder-import.js";
import { sourceRoutes } from "./source.js";
import { roleRoutes } from "./roles.js";
import { desktopUpdateRoutes } from "./desktop-updates.js";
import { type Fetch, updateRoutes } from "./updates.js";
import { type Ctx, type CurrentUser, HttpError, installErrorHandler, type StoreRow } from "./http.js";
import { newToken } from "./passwords.js";
import { Secrets } from "./secrets.js";
import { S3Storage } from "./s3.js";
import { LocalStorage } from "./storage.js";
import { oidcRoutes } from "./oidc.js";
import { samlRoutes } from "./saml.js";
import { passwordRoutes } from "./password.js";
import { accessRequestRoutes } from "./access-requests.js";
import { baseCss, baseHtml, installBasePath, stripBase } from "./base.js";
import { serverSettingsRoutes } from "./server-settings.js";
import { storeRoutes } from "./store.js";
import { statsRoutes } from "./stats.js";
import { repoRoutes } from "./repos.js";
import { vscodeGalleryRoutes } from "./vscode-gallery.js";
import { teamRoutes } from "./teams.js";
import { startRetention, telemetryRoutes } from "./telemetry.js";

export interface KofraApi {
  app: FastifyInstance;
  ctx: Ctx;
  setupToken: string;
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".py": "text/x-python; charset=utf-8",
};

/** Pages rendered by the single-page shell; each loads its module from /assets/pages/. */
export const SHELL_ROUTES = ["/", "/browse", "/top", "/new", "/updates", "/downloads", "/category/:type", "/apps/:slug", "/publish", "/manage/:slug", "/insights/:slug", "/my-apps", "/access-requests", "/developer-access", "/guides/vscode", "/guides/chrome", "/account", "/desktop", "/installed", "/connect"];

/** The console: a separate dashboard for admins, reviewers and people with a responsibility. */
export const CONSOLE_ROUTES = ["/console", "/console/review", "/console/apps", "/console/people", "/console/developers", "/console/teams", "/console/roles", "/console/flows", "/console/access-requests", "/console/settings", "/console/server", "/console/announcements", "/console/code-scanning", "/console/import", "/console/audit"];

/** Old admin addresses, kept working for bookmarks and earlier emails. */
const ADMIN_MOVED: Record<string, string> = { "/admin": "/console", "/admin/users": "/console/people" };
for (const p of ["review", "developers", "teams", "roles", "flows", "access-requests", "settings", "server", "announcements"]) ADMIN_MOVED[`/admin/${p}`] = `/console/${p}`;

/** Whether someone may open the console at all. Each page and every API call behind it still checks its own permission. */
export async function canOpenConsole(db: Db, user: CurrentUser | undefined): Promise<boolean> {
  if (!user || user.via !== "session") return false;
  if (user.role === "admin" || (user.permissions ?? []).length > 0) return true;
  return isApprover(db, user);
}

export function buildApp(opts: { db: Db; config: Config; logger?: boolean | object; fetch?: Fetch; s3Fetch?: Fetch; storage?: import("./storage.js").Storage; mailTransport?: import("./mail.js").TransportFactory; settingsEnv?: NodeJS.ProcessEnv; settingsProbes?: import("./server-settings.js").Probes; restart?: () => void }): KofraApi {
  const { db, config } = opts;
  const setupToken = config.setupToken ?? newToken();
  const app = Fastify({ logger: opts.logger ?? false, bodyLimit: 1024 * 1024, trustProxy: config.trustProxy, rewriteUrl: (req) => stripBase(req.url ?? "/", config.basePath) });

  let cached: StoreRow | undefined;
  const ctx: Ctx = {
    log: app.log,
    mailTransport: opts.mailTransport,
    fetch: opts.fetch,
    db,
    config,
    storage: opts.storage ?? (config.s3 ? new S3Storage(config.s3, { tmpDir: join(config.dataDir, "tmp"), fetch: opts.s3Fetch, fallback: new LocalStorage(config.filesDir) }) : new LocalStorage(config.filesDir)),
    secrets: new Secrets({ secret: config.secret, keyFile: join(config.dataDir, "secret.key") }),
    async store() {
      if (!cached) cached = await db.one<StoreRow>("SELECT id, slug, name, domain, settings, theme, policy FROM stores ORDER BY created_at LIMIT 1");
      return cached;
    },
    invalidateStore() {
      cached = undefined;
    },
  };

  app.register(cookie);
  app.register(multipart, { limits: { fileSize: 64 * 1024 ** 3, files: 50, fields: 200 } });
  installErrorHandler(app);
  installBasePath(app, config);
  installAuth(app, ctx);
  installAuditHooks(app, ctx);

  app.addHook("onSend", async (_req, reply) => {
    reply.header("x-frame-options", "DENY");
    reply.header("referrer-policy", "same-origin");
    reply.header("x-content-type-options", "nosniff");
  });

  storeRoutes(app, ctx, setupToken);
  authRoutes(app, ctx);
  clientSignInRoutes(app, ctx);
  passwordRoutes(app, ctx);
  oidcRoutes(app, ctx);
  samlRoutes(app, ctx);
  teamRoutes(app, ctx);
  accessRequestRoutes(app, ctx);
  repoRoutes(app, ctx);
  vscodeGalleryRoutes(app, ctx);
  catalogueRoutes(app, ctx);
  rolloutRoutes(app, ctx);
  aiRoutes(app, ctx);
  telemetryRoutes(app, ctx);
  statsRoutes(app, ctx);
  startRetention(app, ctx);
  announcementRoutes(app, ctx);
  updateRoutes(app, ctx, { fetch: opts.fetch });
  desktopUpdateRoutes(app, ctx, { fetch: opts.fetch });
  mailRoutes(app, ctx);
  serverSettingsRoutes(app, ctx, { setupToken, env: opts.settingsEnv, probes: opts.settingsProbes, restart: opts.restart });
  developerRoutes(app, ctx);
  profileRoutes(app, ctx);
  bannerRoutes(app, ctx);
  roleRoutes(app, ctx);
  approvalRoutes(app, ctx);
  networkRoutes(app, ctx);
  sourceRoutes(app, ctx);
  scanRoutes(app, ctx);
  auditRoutes(app, ctx);
  importRoutes(app, ctx);
  startScanTimer(app, ctx);
  startImportWatch(app, ctx);

  /* ---------- web UI ---------- */
  // Files are checked with the browser on every use (no-cache) but only sent again when they changed (ETag),
  // so moving around and reloading re-download nothing.
  const transformed = new Map<string, { key: string; body: string }>();
  const webRoot = resolve(config.webRoot);
  const sendFile = async (reply: FastifyReply, name: string, cache = "no-cache", req?: FastifyRequest) => {
    // Only files inside the web root are served, however the name was put together.
    const path = resolve(webRoot, name);
    if (!path.startsWith(webRoot + sep)) throw new HttpError(404, "Not found");
    // One open file handle for the size, date and contents, so they all come from the same file.
    let file: FileHandle | undefined;
    try {
      file = await open(path, "r");
      const info = await file.stat();
      if (!info.isFile()) throw new HttpError(404, "Not found");
      const ext = extname(name);
      let etag = `W/"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`;
      reply.header("cache-control", cache);
      // Under a base path, pages and stylesheets get their links rewritten once per file version.
      const rewrite = config.basePath && (ext === ".html" || ext === ".css");
      if (rewrite) etag = etag.replace(/"$/, `-b"`);
      reply.header("etag", etag);
      if (req?.headers["if-none-match"] === etag) return reply.code(304).send();
      if (rewrite) {
        let hit = transformed.get(name);
        if (!hit || hit.key !== etag) {
          const text = await file.readFile("utf8");
          hit = { key: etag, body: ext === ".html" ? baseHtml(text, config.basePath) : baseCss(text, config.basePath) };
          transformed.set(name, hit);
        }
        return reply.type(MIME[ext] ?? "text/plain").send(hit.body);
      }
      return reply.type(MIME[ext] ?? "application/octet-stream").send(await file.readFile());
    } catch {
      throw new HttpError(404, "Not found");
    } finally {
      await file?.close();
    }
  };
  for (const route of SHELL_ROUTES) app.get(route, (req, reply) => sendFile(reply, "app.html", "no-cache", req));
  // The console page itself is only sent to people who may use it; everyone else goes to the store's home.
  for (const route of CONSOLE_ROUTES) app.get(route, async (req, reply) => {
    if (!req.user) return reply.redirect(`/login?next=${encodeURIComponent(req.url.split("?")[0]!)}`);
    if (!(await canOpenConsole(db, req.user))) return reply.redirect("/");
    reply.header("vary", "cookie");
    return sendFile(reply, "app.html", "private, no-cache", req);
  });
  for (const [from, to] of Object.entries(ADMIN_MOVED)) app.get(from, (req, reply) => reply.redirect(to + (req.url.includes("?") ? req.url.slice(req.url.indexOf("?")) : ""), 301));
  app.get("/login", (req, reply) => sendFile(reply, "login.html", "no-cache", req));
  for (const route of ["/forgot-password", "/reset-password"]) app.get(route, (req, reply) => sendFile(reply, "reset.html", "no-cache", req));
  app.get("/setup", (req, reply) => sendFile(reply, "setup.html", "no-cache", req));
  app.get("/setup/server", (req, reply) => sendFile(reply, "server-setup.html", "no-cache", req));
  app.get<{ Params: { file: string } }>("/assets/:file", (req, reply) => {
    if (!/^[\w.-]+\.(css|js|svg|png|ico)$/.test(req.params.file)) throw new HttpError(404, "Not found");
    return sendFile(reply, req.params.file, "no-cache", req);
  });
  app.get<{ Params: { file: string } }>("/assets/pages/:file", (req, reply) => {
    if (!/^[\w-]+\.js$/.test(req.params.file)) throw new HttpError(404, "Not found");
    return sendFile(reply, `pages/${req.params.file}`, "no-cache", req);
  });
  app.get<{ Params: { file: string } }>("/assets/sdk/:file", (req, reply) => {
    if (!/^[\w-]+\.(js|py|cs|hpp)$/.test(req.params.file)) throw new HttpError(404, "Not found");
    reply.header("access-control-allow-origin", "*");
    return sendFile(reply, `sdk/${req.params.file}`, "no-cache", req);
  });
  app.get<{ Params: { file: string } }>("/assets/fonts/:file", (req, reply) => {
    if (!/^[\w.-]+\.woff2$/.test(req.params.file)) throw new HttpError(404, "Not found");
    return sendFile(reply, `fonts/${req.params.file}`, "public, max-age=31536000, immutable", req);
  });

  return { app, ctx, setupToken };
}
