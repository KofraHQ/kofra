import { isIP } from "node:net";
import { HttpError } from "./http.js";

/*
 * Addresses the server itself calls: GitLab, Fortify SSC or Fortify on Demand, and the AI endpoint. Admins set them
 * in the console. Internal hosts and localhost stay allowed on purpose (an on-prem GitLab or SSC, a local Ollama).
 * Cloud metadata services and other link-local addresses never are, since they can hand out the server's own
 * credentials. Neither are addresses with a user name or password in them, or anything but http and https.
 *
 * The console's Test buttons check the saved settings, so an address typed into a request is never called before
 * it has been checked and saved.
 */

const METADATA_HOSTS = new Set(["metadata.google.internal", "metadata.goog", "metadata", "instance-data", "instance-data.ec2.internal"]);

function ipv4Blocked(ip: string): boolean {
  const [a = 0, b = 0] = ip.split(".").map(Number);
  return a === 0 || (a === 169 && b === 254) || a >= 224;
}

function ipv6Blocked(ip: string): boolean {
  const s = ip.toLowerCase();
  if (s === "::") return true;
  // An IPv4 address written as IPv6 (::ffff:169.254.169.254, which URLs write as ::ffff:a9fe:a9fe).
  const dotted = s.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (dotted?.[1]) return ipv4Blocked(dotted[1]);
  const hex = s.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (hex?.[1] && hex[2]) {
    const hi = parseInt(hex[1], 16), lo = parseInt(hex[2], 16);
    return ipv4Blocked(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  // fe80::/10 is link-local, ff00::/8 is multicast; fd00:ec2::254 is the AWS metadata service over IPv6.
  return /^fe[89ab]/.test(s) || s.startsWith("ff") || s.startsWith("fd00:ec2:");
}

/** Whether the server may call this address. Returns the address without a trailing slash, or throws a 422. */
export function outboundUrl(raw: string, what: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new HttpError(422, `${what}: enter an address starting with https://`);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new HttpError(422, `${what}: the address has to start with https:// or http://`);
  if (url.username || url.password) throw new HttpError(422, `${what}: leave the user name and password out of the address`);
  const host = url.hostname.replace(/^\[|\]$/g, "").replace(/\.$/, "").toLowerCase();
  const kind = isIP(host);
  if (METADATA_HOSTS.has(host) || (kind === 4 && ipv4Blocked(host)) || (kind === 6 && ipv6Blocked(host))) {
    throw new HttpError(422, `${what}: Kofra doesn't call cloud metadata, link-local or multicast addresses`);
  }
  const out = raw.trim();
  let end = out.length;
  // A loop, not a regular expression: /\/+$/ is slow on long runs of slashes.
  while (end > 0 && out[end - 1] === "/") end--;
  return out.slice(0, end);
}
