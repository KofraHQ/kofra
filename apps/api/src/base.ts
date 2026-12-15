import type { FastifyInstance } from "fastify";
import type { Config } from "./config.js";

/*
 * Serving the store under a path (https://host/store) instead of the whole host.
 *
 * Requests may arrive with the base path (a proxy that keeps it) or without it (a proxy that strips it);
 * both work. Everything Kofra sends out carries the base path: redirects, cookies' scope, the URLs in API
 * responses, the web pages' links and files.
 */

/** Removes the base path from the front of a request URL. Anything else is left as it is. */
export function stripBase(url: string, base: string): string {
  if (!base) return url;
  if (url === base) return "/";
  if (url.startsWith(`${base}/`)) return url.slice(base.length);
  if (url.startsWith(`${base}?`)) return `/${url.slice(base.length)}`;
  return url;
}

export const hasBase = (path: string, base: string) => path === base || path.startsWith(`${base}/`) || path.startsWith(`${base}?`);

/** Puts the base path in front of a root-relative path, unless it is already there. */
export function withBase(path: string, base: string): string {
  if (!base || !path.startsWith("/") || path.startsWith("//") || hasBase(path, base)) return path;
  return base + path;
}

const URL_KEYS = new Set(["url", "iconUrl", "logoUrl", "downloadUrl"]);
const OWN_PATH = /^\/(media|download|brand|apps|api)\//;

/** Prefixes the store's own URLs in a response body (only well-known URL fields, never free text). */
export function prefixUrls(value: unknown, base: string): unknown {
  if (Array.isArray(value)) return value.map((v) => prefixUrls(v, base));
  if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = typeof v === "string" && URL_KEYS.has(k) && OWN_PATH.test(v) ? withBase(v, base) : prefixUrls(v, base);
    }
    return out;
  }
  return value;
}

export function installBasePath(app: FastifyInstance, config: Config) {
  const base = config.basePath;
  if (!base) return;
  app.addHook("preSerialization", async (_req, _reply, payload) => prefixUrls(payload, base));
  app.addHook("onSend", async (_req, reply, payload) => {
    const location = reply.getHeader("location");
    if (typeof location === "string" && location.startsWith("/")) reply.header("location", withBase(location, base));
    return payload;
  });
}

/** What the web pages need to run under a base path: where it is, and a map that sends "/assets/..." imports there. */
export function baseHead(base: string): string {
  const map = JSON.stringify({ imports: { "/assets/": `${base}/assets/` } });
  return `<script>window.__KOFRA_BASE=${JSON.stringify(base)};</script><script type="importmap">${map}</script><script src="${base}/assets/base.js"></script>`;
}

/** Makes an HTML page's own links and files point under the base path. */
export function baseHtml(html: string, base: string): string {
  const rewritten = html.replace(/(\s(?:href|src|action)=")\/(?!\/)/g, `$1${base}/`);
  return rewritten.replace(/<head>/i, `<head>${baseHead(base)}`);
}

/** Same for url(/...) references in a stylesheet. */
export function baseCss(css: string, base: string): string {
  return css.replace(/url\((["']?)\/(?!\/)/g, `url($1${base}/`);
}
