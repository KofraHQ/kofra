"use strict";
/*
 * The store's brand colour, ready for VS Code's light and dark themes. It's the same maths the web store uses
 * (packages/theme): in dark themes the colour is lightened only as far as it needs to stay readable, and text on a
 * filled button is white or near-black, whichever reads better.
 */
const HEX = /^#[0-9a-f]{6}$/i;
const DARK_BACKGROUND = "#09090B";

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const toHex = (c) => "#" + c.map((n) => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, "0")).join("").toUpperCase();
function luminance(hex) {
  const [r, g, b] = rgb(hex).map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
const mix = (a, b, w) => { const x = rgb(a), y = rgb(b); return toHex(x.map((v, i) => v + (y[i] - v) * w)); };
const onColor = (fill) => (contrast("#FFFFFF", fill) >= contrast("#09090B", fill) ? "#FFFFFF" : "#09090B");
function lift(color, background, ratio) {
  for (let w = 0; w <= 1.0001; w += 0.05) { const c = mix(color, "#FFFFFF", w); if (contrast(c, background) >= ratio) return c; }
  return "#FFFFFF";
}

/** { light, onLight, hoverLight, dark, onDark, hoverDark } for a store's primary colour, or null when it has none or it isn't a colour. */
function brandColors(primary) {
  if (typeof primary !== "string" || !HEX.test(primary)) return null;
  const light = primary.toUpperCase();
  const dark = lift(light, DARK_BACKGROUND, 4.5);
  const hover = (c) => mix(c, onColor(c) === "#FFFFFF" ? "#000000" : "#FFFFFF", 0.1);
  return { light, onLight: onColor(light), hoverLight: hover(light), dark, onDark: onColor(dark), hoverDark: hover(dark) };
}

module.exports = { brandColors, contrast };
