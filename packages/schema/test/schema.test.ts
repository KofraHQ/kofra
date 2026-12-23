import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  DeclareArtifact,
  RELEASE_TRANSITIONS,
  ReleaseTransitionError,
  SetupRequest,
  Slug,
  assertTransition,
  canTransition,
  isMutable,
  parseManifest,
} from "../src/index.js";

describe("release lifecycle", () => {
  it("allows the normal publish path", () => {
    expect(canTransition("draft", "processing")).toBe(true);
    expect(canTransition("processing", "in_review")).toBe(true);
    expect(canTransition("in_review", "published")).toBe(true);
    expect(canTransition("published", "yanked")).toBe(true);
  });

  it("never lets a published release go back to draft", () => {
    expect(canTransition("published", "draft")).toBe(false);
    expect(() => assertTransition("published", "draft")).toThrow(ReleaseTransitionError);
  });

  it("treats yanked as final", () => {
    expect(RELEASE_TRANSITIONS.yanked).toHaveLength(0);
  });

  it("only allows edits before publishing", () => {
    expect(isMutable("draft")).toBe(true);
    expect(isMutable("published")).toBe(false);
  });
});

describe("slugs", () => {
  it.each(["acme", "acme-editor", "a1"])("accepts %s", (s) => expect(Slug.safeParse(s).success).toBe(true));
  it.each(["-acme", "Acme", "acme_", "a", "acme-"])("rejects %s", (s) => expect(Slug.safeParse(s).success).toBe(false));
});

describe("artifact declaration", () => {
  it("rejects file names with paths", () => {
    const r = DeclareArtifact.safeParse({ fileName: "../etc/passwd", size: 1, sha256: "a".repeat(64), os: "linux", arch: "x64" });
    expect(r.success).toBe(false);
  });
});

describe("kofra.yaml", () => {
  it("parses a manifest and fills defaults", () => {
    const m = parseManifest(`
store: https://apps.example.com
app: acme-editor
artifacts:
  - { path: dist/*.msi, os: windows, arch: x64 }
  - { path: dist/*.deb, os: linux }
`);
    expect(m.channel).toBe("stable");
    expect(m.version).toBe("from-tag");
    expect(m.artifacts[1]?.arch).toBe("any");
    expect(m.listing.ai).toBe("suggest");
  });

  it("requires at least one artifact", () => {
    expect(() => parseManifest("store: https://x.example.com\napp: acme\nartifacts: []\n")).toThrow();
  });
});

describe("setup request", () => {
  it("requires a long enough admin password", () => {
    const r = SetupRequest.safeParse({ admin: { email: "a@example.com", password: randomBytes(3).toString("hex").slice(0, 5) }, store: { name: "Acme" } });
    expect(r.success).toBe(false);
  });
});
