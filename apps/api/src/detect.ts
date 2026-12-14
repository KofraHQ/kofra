/** Works out which operating system and CPU a file is for, and which ones a visitor uses. */

export type Os = "windows" | "macos" | "linux" | "android" | "ios" | "web" | "firmware" | "any";
export type Arch = "x64" | "arm64" | "x86" | "armv7" | "universal" | "any";

const BY_EXTENSION: Array<[RegExp, Os]> = [
  [/\.(msi|msix|msixbundle|appx|exe)$/i, "windows"],
  [/\.(deb|rpm|appimage|snap|flatpak)$/i, "linux"],
  [/\.(dmg|pkg)$/i, "macos"],
  [/\.(apk|aab)$/i, "android"],
  [/\.ipa$/i, "ios"],
  [/\.(bin|hex|img|elf|uf2|fw|dfu)$/i, "firmware"],
];

export function detectOs(fileName: string): Os {
  for (const [re, os] of BY_EXTENSION) if (re.test(fileName)) return os;
  const n = fileName.toLowerCase();
  if (/win(dows|32|64)?[-_.]/.test(n)) return "windows";
  if (/(mac(os)?|darwin|osx)[-_.]/.test(n)) return "macos";
  if (/linux[-_.]/.test(n)) return "linux";
  // Python wheels carry their platform in the name.
  if (n.endsWith(".whl")) {
    if (n.includes("win")) return "windows";
    if (n.includes("macosx")) return "macos";
    if (n.includes("linux")) return "linux";
  }
  return "any";
}

export function detectArch(fileName: string): Arch {
  const n = fileName.toLowerCase();
  if (/(arm64|aarch64)/.test(n)) return "arm64";
  if (/(armv7|armhf|arm32)/.test(n)) return "armv7";
  if (/(x86_64|amd64|x64|win64)/.test(n)) return "x64";
  if (/(universal|fat)/.test(n)) return "universal";
  if (/(i[3-6]86|x86|win32)/.test(n)) return "x86";
  return "any";
}

/** Best guess of the visitor's platform from request headers (client hints first). */
export function detectClient(headers: Record<string, string | string[] | undefined>): { os: Os; arch: Arch } {
  const h = (k: string) => String(headers[k] ?? "").replace(/"/g, "").toLowerCase();
  const ua = h("user-agent");
  const hintPlatform = h("sec-ch-ua-platform");
  const hintArch = h("sec-ch-ua-arch");

  let os: Os = "any";
  const p = hintPlatform || ua;
  if (/android/.test(p)) os = "android";
  else if (/(iphone|ipad|ios)/.test(p)) os = "ios";
  else if (/windows/.test(p)) os = "windows";
  else if (/(mac ?os|macintosh)/.test(p)) os = "macos";
  else if (/(linux|x11|cros|ubuntu|debian)/.test(p)) os = "linux";

  let arch: Arch = "any";
  if (hintArch === "arm" || /(aarch64|arm64)/.test(ua)) arch = "arm64";
  else if (hintArch === "x86" || /(x86_64|win64|wow64|amd64|x64)/.test(ua)) arch = "x64";
  else if (os === "windows" || os === "linux") arch = "x64";
  return { os, arch };
}

/**
 * Picks the file to offer a visitor: same OS and CPU, then same OS with a universal or
 * unspecified CPU, then a file for any OS. Returns undefined when nothing fits.
 */
export function pickArtifact<T extends { os: string; arch: string }>(files: T[], client: { os: string; arch: string }): T | undefined {
  const score = (f: T) => {
    if (f.os === client.os && f.arch === client.arch) return 4;
    if (f.os === client.os && (f.arch === "any" || f.arch === "universal")) return 3;
    if (f.os === client.os && client.arch === "any") return 2;
    if (f.os === "any") return 1;
    return 0;
  };
  let best: T | undefined;
  let bestScore = 0;
  for (const f of files) {
    const s = score(f);
    if (s > bestScore) [best, bestScore] = [f, s];
  }
  return best;
}
