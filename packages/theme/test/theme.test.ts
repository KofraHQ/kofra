import { describe, expect, it } from "vitest";
import { DEFAULT_THEME } from "@kofra/schema";
import { checkContrast, contrastRatio, deriveDark, onColor, semanticColors, toCss } from "../src/index.js";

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

  it("picks dark button text on a light brand colour", () => {
    expect(onColor("#FDE047")).toBe("#09090B");
    expect(onColor("#B45309")).toBe("#FFFFFF");
  });
});

describe("dark palette", () => {
  it("passes every check for the default and for awkward brand colours", () => {
    for (const primary of [DEFAULT_THEME.colors.primary, "#1E3A8A", "#4C1D95", "#000000", "#FDE047"]) {
      const dark = deriveDark({ ...DEFAULT_THEME.colors, primary });
      expect(checkContrast(dark), primary).toEqual([]);
    }
  });

  it("keeps hairline borders visible but quiet", () => {
    const c = semanticColors(DEFAULT_THEME.colors);
    const r = contrastRatio(c.border!, c.background!);
    expect(r).toBeGreaterThan(1.1);
    expect(r).toBeLessThan(1.6);
  });
});

describe("css output", () => {
  it("emits semantic variables and a dark media query in system mode", () => {
    const css = toCss(DEFAULT_THEME);
    expect(css).toContain("--kofra-color-primary: #B45309;");
    expect(css).toContain("--kofra-color-on-primary: #FFFFFF;");
    expect(css).toContain("--kofra-font-body: Geist,");
    expect(css).toContain("@media (prefers-color-scheme: dark)");
  });

  it("quotes font names with spaces and strips anything that could break out", () => {
    const css = toCss({ ...DEFAULT_THEME, fonts: { ...DEFAULT_THEME.fonts, body: 'Evil"; } body { x' } });
    expect(css).toContain('--kofra-font-body: "Evil  body  x"');
    expect(css.match(/}/g)?.length).toBe(5); // root, OS-dark media block, and the two data-theme choices
  });
});
