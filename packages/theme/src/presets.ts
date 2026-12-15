import type { ThemeTokens } from "@kofra/schema";

/** A starting point an admin can pick in Settings → Appearance, then adjust. */
export interface ThemePreset {
  id: string;
  name: string;
  kind: "solid" | "gradient";
  colors: ThemeTokens["colors"];
  gradient: ThemeTokens["gradient"];
  mode?: ThemeTokens["mode"];
  radius?: number;
}

/** Zinc neutrals every preset shares, so only the brand changes. */
const NEUTRAL = { background: "#FFFFFF", surface: "#FAFAFA", text: "#09090B", muted: "#71717A" };

const solid = (id: string, name: string, primary: string, accent: string, extra: Partial<ThemePreset> = {}): ThemePreset => ({
  id, name, kind: "solid", colors: { primary, accent, ...NEUTRAL }, gradient: null, ...extra,
});
const gradient = (id: string, name: string, primary: string, accent: string, g: NonNullable<ThemeTokens["gradient"]>, extra: Partial<ThemePreset> = {}): ThemePreset => ({
  id, name, kind: "gradient", colors: { primary, accent, ...NEUTRAL }, gradient: g, ...extra,
});

/**
 * Every preset passes WCAG AA for text, links and button text on the gradient (a test checks it).
 * Gradient stops are dark enough for white text across their whole length, or, for the pastel ones, light enough for dark text.
 */
export const THEME_PRESETS: ThemePreset[] = [
  solid("amber", "Amber", "#B45309", "#0E7490"),
  solid("ocean", "Ocean", "#1D4ED8", "#0E7490"),
  solid("forest", "Forest", "#15803D", "#B45309"),
  solid("berry", "Berry", "#BE185D", "#6D28D9"),
  solid("graphite", "Graphite", "#27272A", "#2563EB", { radius: 6 }),
  solid("midnight", "Midnight", "#4F46E5", "#0E7490", { mode: "dark" }),
  gradient("sunset", "Sunset", "#C2410C", "#BE185D", { from: "#C2410C", to: "#BE185D", angle: 135 }),
  gradient("aurora", "Aurora", "#6D28D9", "#0F766E", { from: "#0F766E", to: "#6D28D9", angle: 120 }),
  gradient("twilight", "Twilight", "#4338CA", "#BE185D", { from: "#4338CA", via: "#7E22CE", to: "#BE185D", angle: 135 }),
  gradient("lagoon", "Lagoon", "#1D4ED8", "#0E7490", { from: "#1D4ED8", to: "#0E7490", angle: 135 }),
  gradient("ember", "Ember", "#B91C1C", "#0E7490", { from: "#991B1B", via: "#B91C1C", to: "#C2410C", angle: 135 }),
  gradient("meadow", "Meadow", "#15803D", "#0E7490", { from: "#15803D", to: "#0F766E", angle: 135 }),
  gradient("peach", "Peach", "#C2410C", "#BE185D", { from: "#FDBA74", to: "#F9A8D4", angle: 135 }, { radius: 14 }),
  gradient("nebula", "Nebula", "#6D28D9", "#BE185D", { from: "#5B21B6", via: "#7E22CE", to: "#BE185D", angle: 135 }, { mode: "dark" }),
];
