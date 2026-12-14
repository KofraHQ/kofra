import type { ThemeTokens } from "@kofra/schema";
import { contrastRatio, luminance, mix } from "./color.js";

export * from "./color.js";

type Palette = ThemeTokens["colors"];

export interface ContrastIssue {
  pair: string;
  ratio: number;
  required: number;
}

/** The background and text that sit on a filled colour: whichever of white or near-black reads better. */
export function onColor(fill: string): string {
  return contrastRatio("#FFFFFF", fill) >= contrastRatio("#09090B", fill) ? "#FFFFFF" : "#09090B";
}

/** Checks the pairs the UI actually draws against WCAG 2.2 AA. */
export function checkContrast(colors: Palette): ContrastIssue[] {
  const pairs: Array<[string, string, string, number]> = [
    ["text on background", colors.text, colors.background, 4.5],
    ["text on surface", colors.text, colors.surface, 4.5],
    ["secondary text on background", colors.muted, colors.background, 4.5],
    ["secondary text on surface", colors.muted, colors.surface, 4.5],
    ["button text on primary", onColor(colors.primary), colors.primary, 4.5],
    ["primary on background (links, focus)", colors.primary, colors.background, 3],
    ["accent on background", colors.accent, colors.background, 3],
  ];
  return pairs
    .map(([pair, fg, bg, required]) => ({ pair, ratio: round(contrastRatio(fg, bg)), required }))
    .filter((p) => p.ratio < p.required);
}

/** Lightens a colour towards white until it reaches the ratio against a dark background. */
function liftFor(color: string, background: string, ratio: number): string {
  for (let w = 0; w <= 1; w += 0.05) {
    const c = mix(color, "#FFFFFF", w);
    if (contrastRatio(c, background) >= ratio) return c;
  }
  return "#FFFFFF";
}

/**
 * Derives the dark palette. Neutrals are fixed warm darks; brand colours are lifted only as
 * far as needed to stay readable, so the store keeps its identity.
 */
export function deriveDark(colors: Palette): Palette {
  const background = "#09090B";
  return {
    primary: liftFor(colors.primary, background, 4.5),
    accent: liftFor(colors.accent, background, 4.5),
    background,
    surface: "#111113",
    text: "#FAFAFA",
    muted: "#A1A1AA",
  };
}

/** Every colour token the components read, derived from the six stored colours. */
export function semanticColors(c: Palette): Record<string, string> {
  return {
    background: c.background,
    surface: c.surface,
    "surface-raised": luminance(c.background) < 0.1 ? mix(c.surface, c.text, 0.05) : c.background,
    "surface-sunken": mix(c.surface, c.text, 0.03),
    text: c.text,
    muted: c.muted,
    subtle: mix(c.muted, c.background, 0.3),
    border: mix(c.text, c.background, 0.9),
    "border-strong": mix(c.text, c.background, 0.84),
    primary: c.primary,
    "primary-hover": mix(c.primary, onColor(c.primary) === "#FFFFFF" ? "#000000" : "#FFFFFF", 0.1),
    "on-primary": onColor(c.primary),
    "primary-subtle": mix(c.primary, c.background, 0.9),
    "primary-subtle-text": mix(c.primary, c.text, 0.25),
    accent: c.accent,
    "accent-subtle": mix(c.accent, c.background, 0.9),
    ring: mix(c.primary, c.background, 0.45),
  };
}

function colorVars(c: Palette): string[] {
  return Object.entries(semanticColors(c)).map(([k, v]) => `  --kofra-color-${k}: ${v};`);
}

/**
 * Renders theme tokens as the CSS custom properties every component reads. `scope` limits them
 * to one element (the setup preview uses this); it must be a plain class or id selector.
 */
export function toCss(theme: ThemeTokens, scope = ":root"): string {
  if (!/^(:root|[.#][\w-]+)$/.test(scope)) throw new Error(`unsupported scope: ${scope}`);
  const quote = (f: string) => (/^[\w-]+$/.test(f) ? f : `"${f.replace(/["\\\r\n<>;{}]/g, "")}"`);
  const r = theme.radius;
  const common = [
    `  --kofra-font-heading: ${quote(theme.fonts.heading)}, ui-sans-serif, system-ui, sans-serif;`,
    `  --kofra-font-body: ${quote(theme.fonts.body)}, ui-sans-serif, system-ui, sans-serif;`,
    `  --kofra-font-mono: ${quote(theme.fonts.mono)}, ui-monospace, SFMono-Regular, Menlo, monospace;`,
    `  --kofra-radius-sm: ${Math.round(r * 0.75)}px;`,
    `  --kofra-radius-md: ${r}px;`,
    `  --kofra-radius-lg: ${Math.round(r * 1.5)}px;`,
    `  --kofra-control-height: ${theme.density === "compact" ? 32 : 36}px;`,
  ];
  const light = colorVars(theme.colors);
  const dark = colorVars(deriveDark(theme.colors));

  // A person can pick light or dark for themselves (data-theme on the root); that wins over the store's default.
  const choice = `\n${scope}[data-theme="dark"] {\n${dark.join("\n")}\n  color-scheme: dark;\n}\n${scope}[data-theme="light"] {\n${light.join("\n")}\n  color-scheme: light;\n}\n`;
  if (theme.mode === "dark") {
    return `${scope} {\n${[...dark, ...common].join("\n")}\n  color-scheme: dark;\n}\n${choice}`;
  }
  let css = `${scope} {\n${[...light, ...common].join("\n")}\n  color-scheme: ${theme.mode === "system" ? "light dark" : "light"};\n}\n`;
  if (theme.mode === "system") {
    css += `\n@media (prefers-color-scheme: dark) {\n  ${scope}:not([data-theme]) {\n${dark.map((l) => "  " + l).join("\n")}\n  }\n}\n`;
  }
  return css + choice;
}

function round(n: number): number {
  return Math.round(n * 100) / 100;
}
