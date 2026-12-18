/*
 * Small string helpers that run in linear time. Regular expressions such as /\/+$/ slow down badly on long runs of the
 * repeated character, and some of these strings come from requests or remote servers.
 */

/** Removes every `ch` from the start and the end of `s`. */
export function trimChar(s: string, ch: string): string {
  let start = 0;
  let end = s.length;
  while (start < end && s[start] === ch) start++;
  while (end > start && s[end - 1] === ch) end--;
  return s.slice(start, end);
}

/** Removes every `ch` from the end of `s`. */
export function trimEndChar(s: string, ch: string): string {
  let end = s.length;
  while (end > 0 && s[end - 1] === ch) end--;
  return s.slice(0, end);
}

const NOT_IN_EMAIL = /[\s@=,]/;

/** A plain `name@domain.tld` check: one @, a dot inside the domain, and no spaces, `=` or `,` (as in LDAP names). */
export function looksLikeEmail(v?: string): boolean {
  if (!v) return false;
  const at = v.indexOf("@");
  if (at <= 0 || at !== v.lastIndexOf("@")) return false;
  const local = v.slice(0, at);
  const domain = v.slice(at + 1);
  if (NOT_IN_EMAIL.test(local) || NOT_IN_EMAIL.test(domain)) return false;
  // a dot with some text on each side: "x.co" passes, ".com" and "com." don't
  return domain.slice(1, -1).includes(".");
}
