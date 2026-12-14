import { describe, expect, it } from "vitest";
import { detectArch, detectClient, detectOs, pickArtifact } from "../src/detect.js";

describe("file platform detection", () => {
  it.each([
    ["tool-1.0-x64.msi", "windows", "x64"],
    ["tool_1.0_amd64.deb", "linux", "x64"],
    ["tool_1.0_arm64.deb", "linux", "arm64"],
    ["Tool-1.0-universal.dmg", "macos", "universal"],
    ["app-release.apk", "android", "any"],
    ["ext-0.9.vsix", "any", "any"],
    ["pkg-1.0-cp312-win_amd64.whl", "windows", "x64"],
    ["fw-3.1.bin", "firmware", "any"],
    ["tool-1.0-x86_64.AppImage", "linux", "x64"],
  ])("%s → %s/%s", (name, os, arch) => {
    expect(detectOs(name)).toBe(os);
    expect(detectArch(name)).toBe(arch);
  });
});

describe("visitor detection", () => {
  it("reads client hints and user agents", () => {
    expect(detectClient({ "sec-ch-ua-platform": '"Windows"', "sec-ch-ua-arch": '"arm"' })).toEqual({ os: "windows", arch: "arm64" });
    expect(detectClient({ "user-agent": "Mozilla/5.0 (X11; Linux x86_64)" })).toEqual({ os: "linux", arch: "x64" });
    expect(detectClient({ "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)" }).os).toBe("macos");
    expect(detectClient({ "user-agent": "Mozilla/5.0 (Linux; Android 14; Pixel 8)" }).os).toBe("android");
  });

  it("picks the closest file", () => {
    const files = [
      { id: "w", os: "windows", arch: "x64" },
      { id: "wa", os: "windows", arch: "arm64" },
      { id: "l", os: "linux", arch: "any" },
      { id: "x", os: "any", arch: "any" },
    ];
    expect(pickArtifact(files, { os: "windows", arch: "arm64" })?.id).toBe("wa");
    expect(pickArtifact(files, { os: "linux", arch: "x64" })?.id).toBe("l");
    expect(pickArtifact(files, { os: "macos", arch: "arm64" })?.id).toBe("x");
    expect(pickArtifact([{ id: "w", os: "windows", arch: "x64" }], { os: "macos", arch: "x64" })).toBeUndefined();
  });
});
