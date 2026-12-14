import { parse } from "yaml";
import { z } from "zod";
import { Architecture, OperatingSystem, Slug } from "./common.js";
import { AppType } from "./app.js";
import { Channel } from "./release.js";

/** Schema of `kofra.yaml`, read by the CLI, CI integrations and MCP tools. */
export const KofraManifest = z.object({
  store: z.url(),
  app: Slug,
  type: AppType.optional(),
  channel: Channel.default("stable"),
  version: z
    .union([z.literal("from-tag"), z.string().regex(/^from-file:.+/), z.string().regex(/^[0-9A-Za-z.+-]+$/)])
    .default("from-tag"),
  artifacts: z
    .array(
      z.object({
        path: z.string().min(1),
        os: OperatingSystem,
        arch: Architecture.default("any"),
        type: AppType.optional(),
      }),
    )
    .min(1),
  release_notes: z.enum(["changelog", "git-log", "ai", "none"]).default("changelog"),
  listing: z
    .object({
      dir: z.string().default(".kofra/listing"),
      ai: z.enum(["off", "suggest", "fill-missing"]).default("suggest"),
    })
    .default({ dir: ".kofra/listing", ai: "suggest" }),
  attestation: z.enum(["auto", "required", "off"]).default("auto"),
});
export type KofraManifest = z.infer<typeof KofraManifest>;

export function parseManifest(text: string): KofraManifest {
  return KofraManifest.parse(parse(text));
}
