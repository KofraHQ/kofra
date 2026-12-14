import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import Fastify, { type FastifyInstance } from "fastify";
import {
  BUILT_IN_APP_TYPES,
  DEFAULT_POLICY,
  DEFAULT_THEME,
  SetupRequest,
  StoreSettings,
  ThemeTokens,
} from "@kofra/schema";
import { checkContrast, toCss } from "@kofra/theme";
import { hashPassword, newToken, safeEqual } from "./passwords.js";
import { type Repository, SetupAlreadyDoneError } from "./repository.js";

export interface AppOptions {
  repo: Repository;
  /** One-time token required by POST /api/v1/setup. Generated if not given. */
  setupToken?: string;
  logger?: boolean;
  /** Folder with the web UI. Defaults to apps/web/public in this repository. */
  webRoot?: string;
}

const DEFAULT_WEB_ROOT = fileURLToPath(new URL("../../web/public/", import.meta.url));
const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

export interface KofraApi {
  app: FastifyInstance;
  setupToken: string;
}

const PROBLEM = "application/problem+json";

function slugify(name: string): string {
  const s = name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return s.length >= 2 ? s : "store";
}

function defined<T extends object>(o: T | undefined): { [K in keyof T]-?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(o ?? {}).filter(([, v]) => v !== undefined)) as never;
}

export function mergeTheme(partial: SetupRequest["theme"]): ThemeTokens {
  return {
    ...DEFAULT_THEME,
    ...(partial?.radius !== undefined && { radius: partial.radius }),
    ...(partial?.density && { density: partial.density }),
    ...(partial?.mode && { mode: partial.mode }),
    colors: { ...DEFAULT_THEME.colors, ...defined(partial?.colors) },
    fonts: { ...DEFAULT_THEME.fonts, ...defined(partial?.fonts) },
  };
}

export function buildApp(opts: AppOptions): KofraApi {
  const { repo } = opts;
  const setupToken = opts.setupToken ?? newToken();
  const app = Fastify({ logger: opts.logger ?? false, bodyLimit: 1024 * 1024 });

  const problem = (status: number, title: string, detail?: unknown) => ({ type: "about:blank", title, status, detail });

  app.get("/healthz", async () => ({ ok: true }));

  app.get("/api/v1/setup/status", async () => ({ setupRequired: !(await repo.getStore()) }));

  app.post("/api/v1/setup", async (req, reply) => {
    if (await repo.getStore()) {
      return reply.code(409).type(PROBLEM).send(problem(409, "Setup is already complete"));
    }
    const token = req.headers["x-setup-token"];
    if (typeof token !== "string" || !safeEqual(token, setupToken)) {
      return reply.code(401).type(PROBLEM).send(problem(401, "Missing or wrong setup token", "Use the token printed in the server log on first start."));
    }
    const parsed = SetupRequest.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(422).type(PROBLEM).send(problem(422, "Invalid setup request", parsed.error.issues));
    }
    const body = parsed.data;
    const theme = mergeTheme(body.theme);
    const themeCheck = ThemeTokens.safeParse(theme);
    if (!themeCheck.success) {
      return reply.code(422).type(PROBLEM).send(problem(422, "Invalid theme", themeCheck.error.issues));
    }

    const storeId = randomUUID();
    const settings = StoreSettings.parse({
      id: storeId,
      slug: body.store.slug ?? slugify(body.store.name),
      name: body.store.name,
      tagline: body.store.tagline,
      domain: body.store.domain,
      supportEmail: body.store.supportEmail,
      locales: body.store.locales ?? ["en"],
      enabledAppTypes: body.store.enabledAppTypes ?? [...BUILT_IN_APP_TYPES],
      theme,
      policy: { ...DEFAULT_POLICY, ...body.policy },
      poweredByFooter: true,
    });

    try {
      await repo.completeSetup(settings, {
        id: randomUUID(),
        storeId,
        email: body.admin.email,
        name: body.admin.name,
        passwordHash: await hashPassword(body.admin.password),
        isAdmin: true,
      });
    } catch (err) {
      if (err instanceof SetupAlreadyDoneError) {
        return reply.code(409).type(PROBLEM).send(problem(409, "Setup is already complete"));
      }
      throw err;
    }
    req.log.info({ storeId }, "store setup complete");
    return reply.code(201).send({ store: settings, contrastWarnings: checkContrast(theme.colors) });
  });

  app.get("/api/v1/store", async (_req, reply) => {
    const store = await repo.getStore();
    if (!store) return reply.code(503).type(PROBLEM).send(problem(503, "Store is not set up yet"));
    const { policy: _policy, ...publicSettings } = store;
    return publicSettings;
  });

  app.get<{ Querystring: { type?: string; q?: string } }>("/api/v1/apps", async (req) => {
    const type = typeof req.query.type === "string" ? req.query.type.slice(0, 40) : undefined;
    const q = typeof req.query.q === "string" ? req.query.q.slice(0, 100) : undefined;
    const items = await repo.listCatalogue({ type, q });
    return { items, total: items.length };
  });

  // Renders a theme without saving it, for live previews in setup and settings.
  const PreviewBody = SetupRequest.shape.theme.unwrap();
  app.post("/api/v1/theme/preview", async (req, reply) => {
    const parsed = PreviewBody.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).type(PROBLEM).send(problem(422, "Invalid theme", parsed.error.issues));
    const theme = mergeTheme(parsed.data);
    return { css: toCss(theme, ".preview-frame"), issues: checkContrast(theme.colors) };
  });

  app.get("/theme.css", async (_req, reply) => {
    const store = await repo.getStore();
    return reply
      .type("text/css; charset=utf-8")
      .header("cache-control", "public, max-age=300")
      .send(toCss(store?.theme ?? DEFAULT_THEME));
  });

  const webRoot = opts.webRoot ?? DEFAULT_WEB_ROOT;
  const sendFile = async (reply: import("fastify").FastifyReply, name: string) => {
    const safe = normalize(name).replace(/^(\.\.[/\\])+/, "");
    try {
      const body = await readFile(join(webRoot, safe));
      return reply.type(MIME[extname(safe)] ?? "application/octet-stream").send(body);
    } catch {
      return reply.code(404).type(PROBLEM).send(problem(404, "Not found"));
    }
  };
  app.get("/", (_req, reply) => sendFile(reply, "index.html"));
  app.get("/setup", (_req, reply) => sendFile(reply, "setup.html"));
  app.get<{ Params: { file: string } }>("/assets/:file", (req, reply) =>
    /^[\w.-]+\.(css|js|svg)$/.test(req.params.file) ? sendFile(reply, req.params.file) : reply.code(404).send(),
  );
  app.get<{ Params: { file: string } }>("/assets/fonts/:file", async (req, reply) => {
    if (!/^[\w.-]+\.woff2$/.test(req.params.file)) return reply.code(404).send();
    reply.header("cache-control", "public, max-age=31536000, immutable");
    return sendFile(reply, `fonts/${req.params.file}`);
  });

  return { app, setupToken };
}
