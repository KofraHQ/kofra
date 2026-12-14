import type { ThemeTokens } from "@kofra/schema";
import { contrastRatio, luminance, mix } from "./color.js";

export * from "./color.js";

export interface ContrastIssue {
  pair: string;
  ratio: number;
  required: number;
}

/** Checks the pairs a storefront actually draws against WCAG 2.2 AA. */
export function checkContrast(colors: ThemeTokens["colors"]): ContrastIssue[] {
  const pairs: Array<[string, string, string, number]> = [
    ["text on background", colors.text, colors.background, 4.5],
    ["text on surface", colors.text, colors.surface, 4.5],
    ["muted on background", colors.muted, colors.background, 4.5],
    ["white on primary (buttons)", "#FFFFFF", colors.primary, 4.5],
    ["accent on background (large marks)", colors.accent, colors.background, 3],
  ];
  return pairs
    .map(([pair, fg, bg, required]) => ({ pair, ratio: round(contrastRatio(fg, bg)), required }))
    .filter((p) => p.ratio < p.required);
}

/**
 * Derives a dark palette from a light one: dark ground and surface tinted towards the
 * primary colour, light text, and the same accent.
 */
export function deriveDark(colors: ThemeTokens["colors"]): ThemeTokens["colors"] {
  const darkBase = luminance(colors.primary) < 0.05 ? colors.primary : "#0F1522";
  return {
    primary: mix(colors.primary, "#FFFFFF", 0.75),
    accent: colors.accent,
    background: mix(darkBase, "#000000", 0.35),
    surface: mix(darkBase, "#FFFFFF", 0.06),
    text: "#F5F7FA",
    muted: "#A7B0BE",
  };
}

const RADIUS_SCALE = { sm: 0.5, md: 1, lg: 1.6 } as const;

/**
 * Colours derived from the palette: `bar` for the top bar and `on-primary` for text on
 * primary-coloured buttons. In dark mode the primary is lightened, so its text turns dark.
 */
function derived(base: ThemeTokens["colors"], dark: boolean): Record<string, string> {
  return dark
    ? { bar: mix(base.primary, "#000000", 0.45), "on-primary": "#0A0E16" }
    : { bar: base.primary, "on-primary": "#FFFFFF" };
}

function vars(colors: ThemeTokens["colors"], extra: Record<string, string>): string[] {
  return Object.entries({ ...colors, ...extra }).map(([k, v]) => `  --kofra-color-${k}: ${v};`);
}

/** Renders theme tokens as the CSS custom properties every component reads. */
export function toCss(theme: ThemeTokens): string {
  const quote = (f: string) => (/^[\w-]+$/.test(f) ? f : `"${f.replace(/["\\\r\n<>]/g, "")}"`);
  const common = [
    `  --kofra-font-heading: ${quote(theme.fonts.heading)}, system-ui, sans-serif;`,
    `  --kofra-font-body: ${quote(theme.fonts.body)}, system-ui, sans-serif;`,
    `  --kofra-font-mono: ${quote(theme.fonts.mono)}, ui-monospace, monospace;`,
    ...Object.entries(RADIUS_SCALE).map(([k, f]) => `  --kofra-radius-${k}: ${Math.round(theme.radius * f)}px;`),
    `  --kofra-space-unit: ${theme.density === "compact" ? 6 : 8}px;`,
  ];
  const dark = vars(deriveDark(theme.colors), derived(theme.colors, true));
  const light = vars(theme.colors, derived(theme.colors, false));

  const blocks: string[] = [];
  if (theme.mode === "dark") {
    blocks.push(`:root {\n${[...dark, ...common].join("\n")}\n  color-scheme: dark;\n}`);
  } else {
    blocks.push(`:root {\n${[...light, ...common].join("\n")}\n  color-scheme: ${theme.mode === "system" ? "light dark" : "light"};\n}`);
    if (theme.mode === "system") {
      blocks.push(`@media (prefers-color-scheme: dark) {\n  :root {\n${dark.map((l) => "  " + l).join("\n")}\n  }\n}`);
    }
  }
  return blocks.join("\n\n") + "\n";
}

function round(n: number): number {
  return Math.round(n * 100) / 100;
}
