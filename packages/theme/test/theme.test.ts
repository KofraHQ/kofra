import { describe, expect, it } from "vitest";
import { DEFAULT_THEME } from "@kofra/schema";
import { checkContrast, contrastRatio, deriveDark, toCss } from "../src/index.js";

describe("contrast", () => {
  it("matches the WCAG extremes", () => {
    expect(contrastRatio("#000000", "#FFFFFF")).toBeCloseTo(21, 1);
    expect(contrastRatio("#777", "#777")).toBeCloseTo(1, 5);
  });

  it("passes the default theme", () => {
    expect(checkContrast(DEFAULT_THEME.colors)).toEqual([]);
  });

  it("flags low-contrast text", () => {
    const issues = checkContrast({ ...DEFAULT_THEME.colors, text: "#BBBBBB" });
    expect(issues.map((i) => i.pair)).toContain("text on background");
  });
});

describe("dark palette", () => {
  it("keeps text readable on the derived background", () => {
    const dark = deriveDark(DEFAULT_THEME.colors);
    expect(contrastRatio(dark.text, dark.background)).toBeGreaterThan(7);
  });
});

describe("css output", () => {
  it("emits variables and a dark media query in system mode", () => {
    const css = toCss(DEFAULT_THEME);
    expect(css).toContain("--kofra-color-accent: #D97706;");
    expect(css).toContain('--kofra-font-heading: "Space Grotesk"');
    expect(css).toContain("@media (prefers-color-scheme: dark)");
  });

  it("strips quotes from font names", () => {
    const css = toCss({ ...DEFAULT_THEME, fonts: { ...DEFAULT_THEME.fonts, body: 'Evil"; } body { x' } });
    expect(css).not.toContain('";');
  });
});

describe("text on brand colours", () => {
  it("keeps button text readable in light and dark", () => {
    const css = toCss({ ...DEFAULT_THEME, mode: "dark" });
    const get = (name: string) => css.match(new RegExp(`--kofra-color-${name}: (#[0-9A-F]{6});`))![1]!;
    expect(contrastRatio(get("on-primary"), get("primary"))).toBeGreaterThan(4.5);
    expect(contrastRatio("#FFFFFF", get("bar"))).toBeGreaterThan(4.5);
  });
});
