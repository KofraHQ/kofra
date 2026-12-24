import { randomBytes } from "node:crypto";

/*
 * Test credentials are made fresh for each run, so no password, key or secret is written in the test code.
 * The same label gives the same value for the whole run, so a test can sign in with the password it set.
 */
const made = new Map<string, string>();

/** A random value of at least 14 characters for this run. */
export function secret(label: string): string {
  let v = made.get(label);
  if (!v) {
    v = `${label}-${randomBytes(9).toString("base64url")}`;
    made.set(label, v);
  }
  return v;
}

/** A random value too short to be accepted as a password. */
export const tooShort = (): string => randomBytes(3).toString("hex").slice(0, 5);

/** An empty value, for checks that a blank password or secret is refused. */
export const blank = (): string => String();
