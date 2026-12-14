import { z } from "zod";
import { Architecture, OperatingSystem, Sha256 } from "./common.js";

export const ReleaseState = z.enum([
  "draft",
  "processing",
  "in_review",
  "rejected",
  "scheduled",
  "published",
  "deprecated",
  "yanked",
]);
export type ReleaseState = z.infer<typeof ReleaseState>;

/**
 * Every allowed move in the release lifecycle. Anything not listed is refused, so the
 * web, CI and MCP front doors all follow the same rules.
 */
export const RELEASE_TRANSITIONS: Readonly<Record<ReleaseState, readonly ReleaseState[]>> = {
  draft: ["processing"],
  processing: ["in_review", "scheduled", "published", "rejected"],
  in_review: ["scheduled", "published", "rejected"],
  rejected: ["draft"],
  scheduled: ["published", "rejected"],
  published: ["deprecated", "yanked"],
  deprecated: ["published", "yanked"],
  yanked: [],
};

export function canTransition(from: ReleaseState, to: ReleaseState): boolean {
  return RELEASE_TRANSITIONS[from].includes(to);
}

export class ReleaseTransitionError extends Error {
  constructor(
    readonly from: ReleaseState,
    readonly to: ReleaseState,
  ) {
    super(`release cannot move from ${from} to ${to}`);
    this.name = "ReleaseTransitionError";
  }
}

export function assertTransition(from: ReleaseState, to: ReleaseState): void {
  if (!canTransition(from, to)) throw new ReleaseTransitionError(from, to);
}

/** Published releases and their files are immutable; only these states allow edits. */
export function isMutable(state: ReleaseState): boolean {
  return state === "draft" || state === "rejected";
}

export const Channel = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/);
export const DEFAULT_CHANNELS = ["stable", "beta", "nightly"] as const;

export const ReleaseSource = z.enum(["web", "ci", "cli", "mcp"]);
export type ReleaseSource = z.infer<typeof ReleaseSource>;

export const Release = z.object({
  id: z.uuid(),
  storeId: z.uuid(),
  appId: z.uuid(),
  version: z.string().min(1).max(64),
  channel: Channel,
  state: ReleaseState,
  rolloutPercent: z.number().int().min(0).max(100).default(100),
  notes: z.string().max(20_000).optional(),
  source: ReleaseSource,
  createdAt: z.iso.datetime(),
  publishedAt: z.iso.datetime().optional(),
});
export type Release = z.infer<typeof Release>;

export const DeclareArtifact = z.object({
  fileName: z.string().min(1).max(255).refine((n) => !n.includes("/") && !n.includes("\\"), "file name only, no path"),
  size: z.number().int().positive(),
  sha256: Sha256,
  os: OperatingSystem,
  arch: Architecture,
});
export type DeclareArtifact = z.infer<typeof DeclareArtifact>;
