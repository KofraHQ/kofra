import { z } from "zod";

/** URL-safe identifier used for stores, organisations and apps. */
export const Slug = z
  .string()
  .min(2)
  .max(64)
  .regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/, "lowercase letters, digits and hyphens; no leading or trailing hyphen");
export type Slug = z.infer<typeof Slug>;

/** Hex SHA-256 digest. */
export const Sha256 = z.string().regex(/^[a-f0-9]{64}$/, "64 lowercase hex characters");

/** Hex colour, #RGB or #RRGGBB. */
export const HexColor = z.string().regex(/^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/, "hex colour such as #1a2b3c");

export const Locale = z.string().regex(/^[a-z]{2,3}(?:-[A-Z]{2})?$/, "BCP 47 tag such as en or en-IN");

export const OperatingSystem = z.enum(["windows", "macos", "linux", "android", "ios", "web", "firmware", "any"]);
export type OperatingSystem = z.infer<typeof OperatingSystem>;

export const Architecture = z.enum(["x64", "x86", "arm64", "armv7", "amd64", "universal", "any"]);
export type Architecture = z.infer<typeof Architecture>;

/** Who can see an app. */
export const Visibility = z.enum(["public", "unlisted", "org", "private"]);
export type Visibility = z.infer<typeof Visibility>;
