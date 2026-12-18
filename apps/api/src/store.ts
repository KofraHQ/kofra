import { homeOf } from "./banners.js";
import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import {
  BUILT_IN_APP_TYPES,
  DEFAULT_POLICY,
  DEFAULT_THEME,
  SetupRequest,
  StorePolicy,
  ThemeTokens,
} from "@kofra/schema";
import { THEME_PRESETS, checkTheme, toCss } from "@kofra/theme";
import { z } from "zod";
import { createSession, newLocalUser, publicUser } from "./auth.js";
import { type Ctx, HttpError, type StoreRow, requirePermission, requireUser } from "./http.js";
import { hashPassword, safeEqual } from "./passwords.js";
import { trimChar } from "./text.js";

function slugify(name: string): string {
  const s = trimChar(name.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-"), "-").slice(0, 40);
  return s.length >= 2 ? s : "store";
}

function defined<T extends object>(o: T | undefined): { [K in keyof T]-?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(o ?? {}).filter(([, v]) => v !== undefined)) as never;
}

export function mergeTheme(partial: SetupRequest["theme"], base: ThemeTokens = DEFAULT_THEME): ThemeTokens {
  return ThemeTokens.parse({
    ...base,
    ...(partial?.radius !== undefined && { radius: partial.radius }),
    ...(partial?.density && { density: partial.density }),
    ...(partial?.mode && { mode: partial.mode }),
    // null takes a gradient or preset off; leaving them out keeps the current ones.
    ...(partial?.gradient !== undefined && { gradient: partial.gradient }),
    ...(partial?.preset !== undefined && { preset: partial.preset }),
    colors: { ...base.colors, ...defined(partial?.colors) },
    fonts: { ...base.fonts, ...defined(partial?.fonts) },
  });
}

export function themeOf(store: StoreRow | undefined): ThemeTokens {
  const t = ThemeTokens.safeParse(store?.theme);
  return t.success ? t.data : DEFAULT_THEME;
}

export function policyOf(store: StoreRow | undefined): StorePolicy {
  return StorePolicy.parse({ ...DEFAULT_POLICY, ...(store?.policy ?? {}) });
}

/* The uploaded logo lives in settings as base64. Only its address and shape go to the browser. */
type StoredLogo = { mime: string; data: string; hash: string; width: number; height: number };
const LOGO_TYPES = ["image/png", "image/jpeg", "image/webp", "image/svg+xml"];
const MAX_LOGO = 512 * 1024;

function logoOf(settings: Record<string, unknown>) {
  const l = settings.logo as StoredLogo | undefined;
  return l ? { url: `/brand/logo?v=${l.hash}`, width: l.width, height: l.height } : null;
}

function sniffLogo(b: Buffer): string | null {
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.subarray(0, 4).toString() === "RIFF" && b.subarray(8, 12).toString() === "WEBP") return "image/webp";
  const head = b.subarray(0, 2048).toString("utf8");
  if (/<svg[\s>]/i.test(head)) return "image/svg+xml";
  return null;
}

/* With a directory (AD/LDAP) connected, everyone signs in, so each download and install is tied to a person for the stats. */
export function mustSignIn(ctx: Ctx, store: StoreRow | undefined): boolean {
  return !!ctx.config.ldap || !!ctx.config.oidc || policyOf(store).requireSignIn;
}

export function publicStore(s: StoreRow) {
  const settings = s.settings as Record<string, unknown>;
  const policy = policyOf(s);
  return {
    id: s.id,
    slug: s.slug,
    name: s.name,
    domain: s.domain,
    tagline: settings.tagline ?? null,
    supportEmail: settings.supportEmail ?? null,
    enabledAppTypes: (settings.enabledAppTypes as string[] | undefined) ?? [...BUILT_IN_APP_TYPES],
    poweredByFooter: settings.poweredByFooter ?? true,
    logo: logoOf(settings),
    theme: themeOf(s),
    requireSignIn: policy.requireSignIn,
    aiEnabled: !!(settings.ai as { baseUrl?: string } | undefined)?.baseUrl,
  };
}

const StorePatch = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  tagline: z.string().trim().max(160).nullable().optional(),
  supportEmail: z.email().nullable().optional(),
  poweredByFooter: z.boolean().optional(),
  theme: SetupRequest.shape.theme,
  policy: StorePolicy.partial().optional(),
});

export function storeRoutes(app: FastifyInstance, ctx: Ctx, setupToken: string) {
  app.get("/healthz", async () => ({ ok: true, database: ctx.db.kind }));

  app.get("/api/v1/setup/status", async () => ({ setupRequired: !(await ctx.store()) }));

  app.post("/api/v1/setup", async (req, reply) => {
    if (await ctx.store()) throw new HttpError(409, "Setup is already complete");
    const token = req.headers["x-setup-token"];
    if (typeof token !== "string" || !safeEqual(token, setupToken)) {
      throw new HttpError(401, "Missing or wrong setup token", "Use the link or token printed in the server log on first start.");
    }
    const body = SetupRequest.parse(req.body);
    const theme = mergeTheme(body.theme);
    const policy = StorePolicy.parse({ ...DEFAULT_POLICY, ...body.policy });
    const settings = {
      tagline: body.store.tagline,
      supportEmail: body.store.supportEmail,
      locales: body.store.locales ?? ["en"],
      enabledAppTypes: body.store.enabledAppTypes ?? [...BUILT_IN_APP_TYPES],
      poweredByFooter: true,
    };
    const passwordHash = await hashPassword(body.admin.password);

    const admin = await ctx.db.tx(async (db) => {
      const existing = await db.one("SELECT id FROM stores LIMIT 1");
      if (existing) throw new HttpError(409, "Setup is already complete");
      const store = await db.one<{ id: string }>(
        `INSERT INTO stores (slug, name, domain, settings, theme, policy, setup_done_at)
         VALUES ($1, $2, $3, $4, $5, $6, now()) RETURNING id`,
        [body.store.slug ?? slugify(body.store.name), body.store.name, body.store.domain ?? null, settings, theme, policy],
      );
      await db.query("INSERT INTO organizations (store_id, slug, name) VALUES ($1, 'default', $2)", [store!.id, body.store.name]);
      return db.one<{ id: string; store_id: string; email: string; name: string | null; role: string }>(
        `INSERT INTO users (store_id, email, name, password_hash, role, auth_source)
         VALUES ($1, lower($2), $3, $4, 'admin', 'local') RETURNING id, store_id, email, name, role`,
        [store!.id, body.admin.email, body.admin.name ?? null, passwordHash],
      );
    });
    ctx.invalidateStore();
    await ctx.afterSetup?.();
    const store = (await ctx.store())!;
    await createSession(ctx, reply, req, admin!, "setup");
    req.log.info({ storeId: store.id }, "store setup complete");
    return reply.code(201).send({ store: publicStore(store), user: publicUser(admin!), contrastWarnings: checkTheme(theme) });
  });

  app.get("/api/v1/store", async () => {
    const store = await ctx.store();
    if (!store) throw new HttpError(503, "Store is not set up yet");
    return { ...publicStore(store), requireSignIn: mustSignIn(ctx, store) };
  });

  app.get("/api/v1/store/settings", async (req) => {
    requireUser(req, "admin");
    const store = (await ctx.store())!;
    return { ...publicStore(store), policy: policyOf(store), storage: ctx.config.s3 ? { kind: "s3", bucket: ctx.config.s3.bucket, endpoint: ctx.config.s3.endpoint ?? null } : { kind: "local" }, home: homeOf(store.settings), ldapEnabled: !!ctx.config.ldap, signInForced: !!ctx.config.ldap || !!ctx.config.oidc, database: ctx.db.kind };
  });

  app.patch("/api/v1/store", async (req) => {
    requireUser(req, "admin");
    const store = (await ctx.store())!;
    const body = StorePatch.parse(req.body);
    const settings = { ...store.settings };
    if (body.tagline !== undefined) settings.tagline = body.tagline ?? undefined;
    if (body.supportEmail !== undefined) settings.supportEmail = body.supportEmail ?? undefined;
    if (body.poweredByFooter !== undefined) settings.poweredByFooter = body.poweredByFooter;
    const theme = body.theme ? mergeTheme(body.theme, themeOf(store)) : themeOf(store);
    // Only the fields sent change: a partial schema fills in defaults for the rest, which would reset them.
    const sent = ((req.body as { policy?: Record<string, unknown> } | null)?.policy ?? {}) as Record<string, unknown>;
    const changed = Object.fromEntries(Object.entries(body.policy ?? {}).filter(([k]) => k in sent));
    const policy = StorePolicy.parse({ ...policyOf(store), ...changed });
    await ctx.db.query("UPDATE stores SET name = $2, settings = $3, theme = $4, policy = $5 WHERE id = $1", [
      store.id, body.name ?? store.name, settings, theme, policy,
    ]);
    ctx.invalidateStore();
    return publicStore((await ctx.store())!);
  });

  /* ---------- logo ---------- */
  app.post("/api/v1/store/logo", async (req) => {
    requireUser(req, "admin");
    const store = (await ctx.store())!;
    const file = await req.file({ limits: { fileSize: MAX_LOGO, files: 1 } });
    if (!file) throw new HttpError(422, "Attach an image");
    const buf = await file.toBuffer();
    if (file.file.truncated) throw new HttpError(413, "The logo can be at most 512 KB");
    const mime = sniffLogo(buf);
    if (!mime || !LOGO_TYPES.includes(mime)) throw new HttpError(415, "Use a PNG, JPEG, WebP or SVG image");
    if (mime === "image/svg+xml" && /<script|\son\w+\s*=|<foreignObject/i.test(buf.toString("utf8"))) {
      throw new HttpError(422, "That SVG contains scripts", "Export it again as a plain SVG.");
    }
    const field = (n: string) => Number((file.fields[n] as { value?: string } | undefined)?.value);
    const width = Math.round(field("width")), height = Math.round(field("height"));
    // The browser measured the image; keep only sensible shapes (up to 8:1 either way).
    if (!(width > 0 && height > 0 && width <= 10000 && height <= 10000 && width / height <= 8 && height / width <= 8)) {
      throw new HttpError(422, "That image's shape isn't supported", "Use a logo no more than 8 times wider than it is tall.");
    }
    const logo: StoredLogo = { mime, data: buf.toString("base64"), hash: createHash("sha256").update(buf).digest("hex").slice(0, 12), width, height };
    await ctx.db.query("UPDATE stores SET settings = $2 WHERE id = $1", [store.id, { ...store.settings, logo }]);
    ctx.invalidateStore();
    return publicStore((await ctx.store())!);
  });

  app.delete("/api/v1/store/logo", async (req) => {
    requireUser(req, "admin");
    const store = (await ctx.store())!;
    const { logo: _gone, ...rest } = store.settings;
    await ctx.db.query("UPDATE stores SET settings = $2 WHERE id = $1", [store.id, rest]);
    ctx.invalidateStore();
    return publicStore((await ctx.store())!);
  });

  // Public: the sign-in page shows it too. The version in the address makes it safe to cache for a year.
  app.get("/brand/logo", async (_req, reply) => {
    const l = (await ctx.store())?.settings.logo as StoredLogo | undefined;
    if (!l) throw new HttpError(404, "No logo");
    return reply
      .type(l.mime)
      .header("cache-control", "public, max-age=31536000, immutable")
      .header("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; sandbox")
      .header("x-content-type-options", "nosniff")
      .send(Buffer.from(l.data, "base64"));
  });

  const PreviewBody = SetupRequest.shape.theme.unwrap();
  app.post("/api/v1/theme/preview", async (req) => {
    const theme = mergeTheme(PreviewBody.parse(req.body ?? {}));
    return { css: toCss(theme, ".preview-frame"), issues: checkTheme(theme) };
  });

  app.get("/api/v1/theme/presets", async () => ({ items: THEME_PRESETS }));

  app.get("/theme.css", async (_req, reply) => {
    return reply
      .type("text/css; charset=utf-8")
      .header("cache-control", "no-cache")
      .send(toCss(themeOf(await ctx.store())));
  });

  /* ---------- people ---------- */
  const NewUser = z.object({
    email: z.email(),
    name: z.string().trim().max(80).optional(),
    password: z.string().min(12).max(256),
    role: z.enum(["admin", "publisher", "member"]).default("member"),
  });
  const UserPatch = z.object({
    role: z.enum(["admin", "publisher", "member"]).optional(),
    status: z.enum(["active", "disabled"]).optional(),
    password: z.string().min(12).max(256).optional(),
  });

  app.get("/api/v1/users", async (req) => {
    const me = requirePermission(req, "people.manage");
    return {
      items: await ctx.db.query(
        `SELECT u.id, u.email, u.name, u.username, u.team, u.role, u.status, u.auth_source AS "authSource", u.last_login_at AS "lastLoginAt", u.created_at AS "createdAt",
                coalesce((SELECT json_agg(json_build_object('id', r.id, 'name', r.name) ORDER BY lower(r.name))
                            FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = u.id), '[]') AS roles
           FROM users u WHERE u.store_id = $1 ORDER BY u.created_at`,
        [me.storeId],
      ),
      // People managers who aren't admins can't make admins or change them.
      canManageAdmins: me.role === "admin",
    };
  });

  app.post("/api/v1/users", async (req, reply) => {
    const me = requirePermission(req, "people.manage");
    const body = NewUser.parse(req.body);
    if (body.role === "admin" && me.role !== "admin") throw new HttpError(403, "Only admins can add admins");
    const exists = await ctx.db.one("SELECT 1 FROM users WHERE store_id = $1 AND lower(email) = lower($2)", [me.storeId, body.email]);
    if (exists) throw new HttpError(409, "A user with that email already exists");
    const user = await newLocalUser(ctx.db, me.storeId, body);
    return reply.code(201).send({ user: publicUser(user!) });
  });

  app.patch<{ Params: { id: string } }>("/api/v1/users/:id", async (req) => {
    const me = requirePermission(req, "people.manage");
    const body = UserPatch.parse(req.body);
    if (req.params.id === me.id && (body.role && body.role !== me.role || body.status === "disabled")) {
      throw new HttpError(409, me.role === "admin" ? "You can't remove your own admin access" : "You can't change your own access");
    }
    const target = await ctx.db.one<{ auth_source: string; role: string }>("SELECT auth_source, role FROM users WHERE id = $1 AND store_id = $2", [req.params.id, me.storeId]);
    if (!target) throw new HttpError(404, "User not found");
    if (me.role !== "admin" && (target.role === "admin" || body.role === "admin")) throw new HttpError(403, "Only admins can change admins");
    if (body.password && target.auth_source !== "local") throw new HttpError(409, "This account signs in with LDAP; change the password there");
    if (body.role) await ctx.db.query("UPDATE users SET role = $2 WHERE id = $1", [req.params.id, body.role]);
    if (body.status) {
      await ctx.db.query("UPDATE users SET status = $2 WHERE id = $1", [req.params.id, body.status]);
      if (body.status === "disabled") await ctx.db.query("DELETE FROM sessions WHERE user_id = $1", [req.params.id]);
    }
    if (body.password) await ctx.db.query("UPDATE users SET password_hash = $2 WHERE id = $1", [req.params.id, await hashPassword(body.password)]);
    return { ok: true };
  });
}
