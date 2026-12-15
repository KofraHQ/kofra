import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import cookie from "@fastify/cookie";
import multipart from "@fastify/multipart";
import Fastify, { type FastifyInstance, type FastifyReply } from "fastify";
import { aiRoutes } from "./ai.js";
import { announcementRoutes } from "./announcements.js";
import { authRoutes, installAuth } from "./auth.js";
import { catalogueRoutes } from "./catalogue.js";
import type { Config } from "./config.js";
import type { Db } from "./db.js";
import { mailRoutes } from "./mail.js";
import { developerRoutes } from "./developers.js";
import { type Fetch, updateRoutes } from "./updates.js";
import { type Ctx, HttpError, installErrorHandler, type StoreRow } from "./http.js";
import { newToken } from "./passwords.js";
import { Secrets } from "./secrets.js";
import { S3Storage } from "./s3.js";
import { LocalStorage } from "./storage.js";
import { oidcRoutes } from "./oidc.js";
import { passwordRoutes } from "./password.js";
import { accessRequestRoutes } from "./access-requests.js";
import { serverSettingsRoutes } from "./server-settings.js";
import { storeRoutes } from "./store.js";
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
export const SHELL_ROUTES = ["/", "/browse", "/apps/:slug", "/publish", "/manage/:slug", "/insights/:slug", "/my-apps", "/admin", "/admin/review", "/admin/users", "/admin/developers", "/admin/teams", "/admin/access-requests", "/developer-access", "/guides/vscode", "/admin/settings", "/admin/server", "/admin/announcements", "/account", "/desktop", "/installed"];

export function buildApp(opts: { db: Db; config: Config; logger?: boolean | object; fetch?: Fetch; s3Fetch?: Fetch; storage?: import("./storage.js").Storage; mailTransport?: import("./mail.js").TransportFactory; settingsEnv?: NodeJS.ProcessEnv; settingsProbes?: import("./server-settings.js").Probes; restart?: () => void }): KofraApi {
  const { db, config } = opts;
  const setupToken = config.setupToken ?? newToken();
  const app = Fastify({ logger: opts.logger ?? false, bodyLimit: 1024 * 1024, trustProxy: true });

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
  installAuth(app, ctx);

  app.addHook("onSend", async (_req, reply) => {
    reply.header("x-frame-options", "DENY");
    reply.header("referrer-policy", "same-origin");
  });

  storeRoutes(app, ctx, setupToken);
  authRoutes(app, ctx);
  passwordRoutes(app, ctx);
  oidcRoutes(app, ctx);
  teamRoutes(app, ctx);
  accessRequestRoutes(app, ctx);
  repoRoutes(app, ctx);
  vscodeGalleryRoutes(app, ctx);
  catalogueRoutes(app, ctx);
  aiRoutes(app, ctx);
  telemetryRoutes(app, ctx);
  startRetention(app, ctx);
  announcementRoutes(app, ctx);
  updateRoutes(app, ctx, { fetch: opts.fetch });
  mailRoutes(app, ctx);
  serverSettingsRoutes(app, ctx, { setupToken, env: opts.settingsEnv, probes: opts.settingsProbes, restart: opts.restart });
  developerRoutes(app, ctx);

  /* ---------- web UI ---------- */
  const sendFile = async (reply: FastifyReply, name: string, cache = "no-cache") => {
    try {
      const body = await readFile(join(config.webRoot, name));
      return reply.type(MIME[extname(name)] ?? "application/octet-stream").header("cache-control", cache).send(body);
    } catch {
      throw new HttpError(404, "Not found");
    }
  };
  for (const route of SHELL_ROUTES) app.get(route, (_req, reply) => sendFile(reply, "app.html"));
  app.get("/login", (_req, reply) => sendFile(reply, "login.html"));
  for (const route of ["/forgot-password", "/reset-password"]) app.get(route, (_req, reply) => sendFile(reply, "reset.html"));
  app.get("/setup", (_req, reply) => sendFile(reply, "setup.html"));
  app.get("/setup/server", (_req, reply) => sendFile(reply, "server-setup.html"));
  app.get<{ Params: { file: string } }>("/assets/:file", (req, reply) => {
    if (!/^[\w.-]+\.(css|js|svg|png|ico)$/.test(req.params.file)) throw new HttpError(404, "Not found");
    return sendFile(reply, req.params.file);
  });
  app.get<{ Params: { file: string } }>("/assets/pages/:file", (req, reply) => {
    if (!/^[\w-]+\.js$/.test(req.params.file)) throw new HttpError(404, "Not found");
    return sendFile(reply, `pages/${req.params.file}`);
  });
  app.get<{ Params: { file: string } }>("/assets/sdk/:file", (req, reply) => {
    if (!/^[\w-]+\.(js|py|cs|hpp)$/.test(req.params.file)) throw new HttpError(404, "Not found");
    reply.header("access-control-allow-origin", "*");
    return sendFile(reply, `sdk/${req.params.file}`);
  });
  app.get<{ Params: { file: string } }>("/assets/fonts/:file", (req, reply) => {
    if (!/^[\w.-]+\.woff2$/.test(req.params.file)) throw new HttpError(404, "Not found");
    return sendFile(reply, `fonts/${req.params.file}`, "public, max-age=31536000, immutable");
  });

  return { app, ctx, setupToken };
}
