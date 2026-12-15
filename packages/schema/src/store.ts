import { z } from "zod";
import { HexColor, Locale, Slug } from "./common.js";

export const ThemeTokens = z.object({
  colors: z.object({
    primary: HexColor,
    accent: HexColor,
    background: HexColor,
    surface: HexColor,
    text: HexColor,
    muted: HexColor,
  }),
  fonts: z.object({
    heading: z.string().min(1).max(120),
    body: z.string().min(1).max(120),
    mono: z.string().min(1).max(120),
  }),
  radius: z.number().int().min(0).max(32),
  density: z.enum(["compact", "comfortable"]),
  mode: z.enum(["light", "dark", "system"]),
  /** A gradient for the brand surfaces (primary buttons, the sidebar's brand, page banners). Null for flat colour. */
  gradient: z.object({
    from: HexColor,
    via: HexColor.optional(),
    to: HexColor,
    angle: z.number().int().min(0).max(360).default(135),
  }).nullable().optional(),
  /** The preset this theme started from, so the settings page can show it chosen. */
  preset: z.string().max(40).nullable().optional(),
});
export type ThemeTokens = z.infer<typeof ThemeTokens>;
export type ThemeGradient = NonNullable<ThemeTokens["gradient"]>;

export const DEFAULT_THEME: ThemeTokens = {
  colors: {
    // Kofra amber, dark enough for white button text (5:1).
    primary: "#B45309",
    accent: "#0E7490",
    // Zinc neutrals (shadcn/ui).
    background: "#FFFFFF",
    surface: "#FAFAFA",
    text: "#09090B",
    muted: "#71717A",
  },
  // Geist ships with Kofra; nothing is loaded from outside the store.
  fonts: { heading: "Geist", body: "Geist", mono: "Geist Mono" },
  radius: 10,
  density: "comfortable",
  mode: "system",
};

export const ReviewMode = z.enum(["auto", "new-apps", "every-release"]);

/**
 * One of the internet addresses apps may contact: a domain (which covers its subdomains), an IPv4 address or an
 * IPv4 range. A pasted URL or "*.example.com" is reduced to its domain.
 */
export const AllowedHost = z.string().trim().toLowerCase()
  .transform((s) => {
    const bare = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, "").replace(/^\*\./, "");
    return /^[\d.]+\/\d+$/.test(bare) ? bare : bare.replace(/[/?#].*$/, "").replace(/:\d+$/, "").replace(/\.$/, "");
  })
  .refine(
    (s) => /^(?:[a-z0-9_](?:[a-z0-9_-]{0,61}[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(s)
      || /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\/(?:[0-9]|[12]\d|3[0-2]))?$/.test(s),
    "Use a domain such as example.com, an IPv4 address or a range such as 10.0.0.0/8",
  );

export const StorePolicy = z.object({
  reviewMode: ReviewMode,
  whoCanPublish: z.enum(["anyone", "invited", "domain-allowlist"]),
  allowedEmailDomains: z.array(z.string()).default([]),
  maxUploadBytes: z.number().int().positive(),
  requireTwoFactorForPublishers: z.boolean(),
  /** When true, only signed-in users can browse and download. */
  requireSignIn: z.boolean().default(true),
  /** Days to keep raw telemetry events. Issues and their counts stay. 0 keeps everything. */
  telemetryRetentionDays: z.number().int().min(0).max(3650).default(90),
  /** Internet addresses apps may contact. The network check flags every other address it finds to approvers. */
  allowedHosts: z.array(AllowedHost).max(500).default([])
    .transform((list) => [...new Set(list)].sort()),
});
export type StorePolicy = z.infer<typeof StorePolicy>;

export const DEFAULT_POLICY: StorePolicy = {
  reviewMode: "new-apps",
  whoCanPublish: "invited",
  allowedEmailDomains: [],
  maxUploadBytes: 4 * 1024 ** 3,
  // Two-factor sign-in is planned; until it exists this stays off.
  requireTwoFactorForPublishers: false,
  requireSignIn: true,
  telemetryRetentionDays: 90,
  allowedHosts: [],
};

export const StoreSettings = z.object({
  id: z.uuid(),
  slug: Slug,
  name: z.string().min(1).max(80),
  tagline: z.string().max(160).optional(),
  domain: z.string().max(253).optional(),
  supportEmail: z.email().optional(),
  locales: z.array(Locale).min(1),
  enabledAppTypes: z.array(z.string()).min(1),
  theme: ThemeTokens,
  policy: StorePolicy,
  poweredByFooter: z.boolean(),
});
export type StoreSettings = z.infer<typeof StoreSettings>;

/** Body of POST /api/v1/setup. Everything except the admin and store name has a default. */
export const SetupRequest = z.object({
  admin: z.object({
    email: z.email(),
    password: z.string().min(12, "use at least 12 characters").max(256),
    name: z.string().max(80).optional(),
  }),
  store: z.object({
    name: z.string().min(1).max(80),
    slug: Slug.optional(),
    tagline: z.string().max(160).optional(),
    domain: z.string().max(253).optional(),
    supportEmail: z.email().optional(),
    locales: z.array(Locale).min(1).optional(),
    enabledAppTypes: z.array(z.string()).min(1).optional(),
  }),
  /** Any subset of the theme; unset tokens keep their defaults. */
  theme: ThemeTokens.extend({
    colors: ThemeTokens.shape.colors.partial(),
    fonts: ThemeTokens.shape.fonts.partial(),
  })
    .partial()
    .optional(),
  policy: StorePolicy.partial().optional(),
});
export type SetupRequest = z.infer<typeof SetupRequest>;
