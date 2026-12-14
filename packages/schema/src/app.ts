import { z } from "zod";
import { Locale, Slug, Visibility } from "./common.js";

/**
 * App types are provided by adapters. The core only knows their ids; these are the
 * adapters planned for the first releases.
 */
export const BUILT_IN_APP_TYPES = [
  "generic",
  "windows",
  "macos",
  "linux",
  "android",
  "ios",
  "vscode-extension",
  "python",
  "firmware",
  "web",
  "mcp-server",
  "browser-extension",
] as const;

export const AppType = z.string().regex(/^[a-z][a-z0-9-]{1,40}$/);
export type AppType = z.infer<typeof AppType>;

export const App = z.object({
  id: z.uuid(),
  storeId: z.uuid(),
  orgId: z.uuid(),
  slug: Slug,
  type: AppType,
  /** Format-specific identity: Android package name, bundle ID, VSIX publisher.name, PyPI name. */
  externalId: z.string().min(1).max(255).optional(),
  visibility: Visibility,
  category: z.string().max(64).optional(),
  licence: z.string().max(64).optional(),
  createdAt: z.iso.datetime(),
});
export type App = z.infer<typeof App>;

export const CreateApp = App.pick({ slug: true, type: true, externalId: true, visibility: true, category: true, licence: true });
export type CreateApp = z.infer<typeof CreateApp>;

export const Listing = z.object({
  appId: z.uuid(),
  locale: Locale,
  title: z.string().min(1).max(80),
  shortDescription: z.string().max(160),
  description: z.string().max(20_000),
  /** Fields drafted by AI that no person has accepted yet. */
  aiSuggested: z.array(z.string()).default([]),
});
export type Listing = z.infer<typeof Listing>;
