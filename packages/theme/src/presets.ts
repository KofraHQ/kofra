import type { ThemeTokens } from "@kofra/schema";

/** A starting point an admin can pick in Settings → Appearance, then adjust. */
export interface ThemePreset {
  id: string;
  name: string;
  /** One line under the name, so admins can tell the presets apart. */
  note: string;
  kind: "solid" | "gradient";
  colors: ThemeTokens["colors"];
  gradient: ThemeTokens["gradient"];
  mode?: ThemeTokens["mode"];
  radius?: number;
}

/** Zinc neutrals every preset shares, so only the brand changes. */
const NEUTRAL = { background: "#FFFFFF", surface: "#FAFAFA", text: "#09090B", muted: "#71717A" };

const solid = (id: string, name: string, note: string, primary: string, accent: string, extra: Partial<ThemePreset> = {}): ThemePreset => ({
  id, name, note, kind: "solid", colors: { primary, accent, ...NEUTRAL }, gradient: null, ...extra,
});

/**
 * A short list of flat brand colours, the way mainstream design systems do it: one strong primary on calm neutrals.
 * Each primary is a shade that keeps white button text and links at WCAG AA or better (a test checks it, in light and
 * dark). Every preset works in light, dark and system mode, so there are no dark-only presets, and a gradient can
 * still be added to any of them in the editor.
 */
export const THEME_PRESETS: ThemePreset[] = [
  solid("amber", "Amber", "Kofra default", "#B45309", "#0E7490"),
  solid("blue", "Blue", "Classic, trusted", "#0B57D0", "#0E7490"),
  solid("indigo", "Indigo", "Modern, calm", "#4F46E5", "#0E7490"),
  solid("teal", "Teal", "Fresh, distinct", "#0F766E", "#4F46E5"),
  solid("green", "Green", "Natural, positive", "#15803D", "#B45309"),
  solid("graphite", "Graphite", "Neutral, quiet", "#27272A", "#0B57D0", { radius: 6 }),
];
