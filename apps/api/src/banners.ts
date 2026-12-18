import { randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { type Ctx, HttpError, requireUser } from "./http.js";
import { storeImage } from "./catalogue.js";
import { mustSignIn } from "./store.js";

/*
 * The banners at the top of Discover. Kofra designs them itself from each app (featured apps and
 * apps launched in the last few weeks), so nobody has to make artwork app by app. Admins can add
 * their own banners too, with an image and a link, for news, events or anything else.
 */

const IMAGE_PATH = /^\/media\/banner\/[a-f0-9]{64}\.(png|jpg|webp)$/;
const LINK = z.string().trim().max(500).refine((v) => !v || /^\/[^/\\]/.test(v) || /^https?:\/\/[^\s]+$/i.test(v), "Links are a page in the store, like /apps/fleet-flasher, or a web address starting with https://");

export const Banner = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,40}$/).optional(),
  title: z.string().trim().min(1, "Give every banner a title").max(80),
  subtitle: z.string().trim().max(200).optional(),
  imageUrl: z.string().trim().max(500).refine((v) => !v || IMAGE_PATH.test(v) || /^https:\/\/[^\s]+$/i.test(v), "Upload an image, or use a web address starting with https://").optional(),
  link: LINK.optional(),
  linkLabel: z.string().trim().max(30).optional(),
  tone: z.number().int().min(0).max(7).default(0),
  /** Off when the image already has its own words, like a finished poster. */
  showText: z.boolean().default(true),
  enabled: z.boolean().default(true),
});
export type Banner = z.infer<typeof Banner>;

export const HomeSettings = z.object({
  /** Promoted apps, or the most installed this month when none are promoted. */
  featured: z.boolean().default(true),
  /** Apps first published in the last 30 days. */
  newApps: z.boolean().default(true),
  banners: z.array(Banner).max(10).default([]),
});
export type HomeSettings = z.infer<typeof HomeSettings>;

export function homeOf(settings: Record<string, unknown> | undefined): HomeSettings {
  const parsed = HomeSettings.safeParse(settings?.home ?? {});
  return parsed.success ? parsed.data : HomeSettings.parse({});
}

const EXT: Record<string, string> = { png: "image/png", jpg: "image/jpeg", webp: "image/webp" };

export function bannerRoutes(app: FastifyInstance, ctx: Ctx) {
  /** What Discover shows above the shelves. */
  app.get("/api/v1/home", async (req) => {
    const store = await ctx.store();
    if (!store) throw new HttpError(503, "Store is not set up yet");
    if (mustSignIn(ctx, store)) requireUser(req);
    const home = homeOf(store.settings);
    return { ...home, banners: home.banners.filter((b) => b.enabled) };
  });

  app.put("/api/v1/store/home", async (req) => {
    requireUser(req, "admin");
    const body = HomeSettings.parse(req.body ?? {});
    const home = { ...body, banners: body.banners.map((b) => ({ ...b, id: b.id ?? randomUUID().slice(0, 8) })) };
    const store = (await ctx.store())!;
    await ctx.db.query("UPDATE stores SET settings = $2 WHERE id = $1", [store.id, { ...store.settings, home }]);
    ctx.invalidateStore();
    // Answer with what was saved, read back from the database.
    return homeOf((await ctx.store())?.settings);
  });

  app.post("/api/v1/store/banner-image", async (req) => {
    requireUser(req, "admin");
    const file = await req.file();
    if (!file) throw new HttpError(422, "Attach an image");
    const img = await storeImage(ctx, file);
    const ext = Object.entries(EXT).find(([, t]) => t === img.contentType)![0];
    return { imageUrl: `/media/banner/${img.key}.${ext}` };
  });

  app.get<{ Params: { file: string } }>("/media/banner/:file", async (req, reply) => {
    const store = await ctx.store();
    if (!store) throw new HttpError(503, "Store is not set up yet");
    if (mustSignIn(ctx, store)) requireUser(req);
    const m = /^([a-f0-9]{64})\.(png|jpg|webp)$/.exec(req.params.file);
    if (!m) throw new HttpError(404, "Not found");
    // Only images a banner uses, so this can't be used to read other stored files.
    const used = homeOf(store.settings).banners.some((b) => b.imageUrl === `/media/banner/${req.params.file}`);
    if (!used && !requireAdminQuietly(req)) throw new HttpError(404, "Not found");
    const { stream, size } = await ctx.storage.open(m[1]!).catch(() => { throw new HttpError(404, "Not found"); });
    return reply
      .type(EXT[m[2]!]!)
      .header("content-length", size)
      .header("cache-control", "private, max-age=86400")
      .header("x-content-type-options", "nosniff")
      .send(stream);
  });
}

/** Admins see an image they just uploaded before they save the banner. */
const requireAdminQuietly = (req: { user?: { role: string } }) => req.user?.role === "admin";
