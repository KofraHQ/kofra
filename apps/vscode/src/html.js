"use strict";
const crypto = require("node:crypto");
const { esc } = require("./markdown.js");

/** The shell of a web view page; scriptUri may be one address or a list loaded in order. Only our own script (by nonce) and style run; images may only be data addresses. */
function page({ cspSource, cssUri, scriptUri, title, bodyClass = "" }) {
  const nonce = crypto.randomBytes(16).toString("base64");
  const csp = `default-src 'none'; img-src data:; style-src ${cspSource}; font-src ${cspSource}; script-src 'nonce-${nonce}';`;
  return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${esc(title)}</title><link rel="stylesheet" href="${cssUri}"></head><body class="${bodyClass}"><div id="app"></div>${[].concat(scriptUri).map((u) => `<script nonce="${nonce}" src="${u}"></script>`).join("")}</body></html>`;
}

const COLORS = ["#4f46e5", "#0891b2", "#059669", "#d97706", "#db2777", "#7c3aed", "#dc2626", "#2563eb"];
/** A steady colour and initials for an extension without an icon, so the same extension always looks the same. */
function placeholder(id, displayName) {
  let h = 0;
  for (const ch of id) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const words = displayName.replace(/[^\p{L}\p{N} ]/gu, " ").split(/\s+/).filter(Boolean);
  const initials = ((words[0]?.[0] ?? "?") + (words[1]?.[0] ?? "")).toUpperCase();
  return { color: COLORS[h % COLORS.length], initials };
}

module.exports = { page, placeholder };
