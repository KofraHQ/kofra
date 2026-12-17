import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Db } from "./db.js";
import { type Ctx, HttpError, requireUser } from "./http.js";

/*
 * Profiles. Usernames are never typed by people: they come from the account itself, so they're
 * the same everywhere and can't be changed.
 *
 * - Directory (LDAP or Active Directory) accounts: the directory's account ID (sAMAccountName,
 *   or uid on other directories), set again on every sign-in.
 * - Single sign-on accounts: the part before the @ of the name the provider signs them in with
 *   (preferred_username, or the email).
 * - Store accounts (email and password): the part before the @ of their email, with a number
 *   added if someone already has it.
 *
 * The email always comes from the sign-in and can't be changed here either. The first time
 * someone signs in, the store asks only for their full name and their team. The team is what the
 * person says; it grants nothing. Membership of the teams that control who sees private apps
 * stays with admins.
 */

const Profile = z.object({
  name: z.string().trim().min(1, "Enter your name").max(80),
  team: z.string().trim().min(1, "Enter your team").max(80),
});

/** An account name as a username: "CORP\\VKarni" and "VKarni@corp.example" both give "vkarni". */
export function accountUsername(raw: string | null | undefined): string | undefined {
  let v = String(raw ?? "").trim();
  if (v.includes("\\")) v = v.slice(v.lastIndexOf("\\") + 1);
  if (v.includes("@")) v = v.slice(0, v.indexOf("@"));
  v = v.toLowerCase().replace(/[\s\0-\x1f\x7f]+/g, "").slice(0, 64);
  return v || undefined;
}

/** A username from an email for store accounts: "Priya.Raman@acme.com" gives "priya.raman". */
export function suggestUsername(email: string): string {
  const base = email.split("@")[0]!.toLowerCase().replace(/[^a-z0-9._-]+/g, "").replace(/^[._-]+/, "").slice(0, 32);
  return base.length >= 2 ? base : `user${base}`;
}

const taken = (db: Db, storeId: string, name: string, userId: string) =>
  db.one("SELECT 1 FROM users WHERE store_id = $1 AND lower(username) = lower($2) AND id <> $3", [storeId, name, userId]);

async function freeUsername(db: Db, storeId: string, wanted: string, userId: string, from = 0): Promise<string> {
  for (let i = from; i < 50; i++) {
    const candidate = i === 0 ? wanted : `${wanted.slice(0, 29)}${i + 1}`;
    if (!(await taken(db, storeId, candidate, userId))) return candidate;
  }
  return `${wanted.slice(0, 20)}-${userId.slice(0, 8)}`;
}

/**
 * Gives a directory or single sign-on account the username its company account has. The company's
 * name wins: a store account that happened to get the same name moves to a numbered one.
 */
export async function setAccountUsername(db: Db, storeId: string, userId: string, account: string | undefined) {
  const wanted = accountUsername(account);
  if (!wanted) return ensureUsername(db, storeId, userId);
  const holder = await db.one<{ id: string; auth_source: string; email: string }>(
    "SELECT id, auth_source, email FROM users WHERE store_id = $1 AND lower(username) = $2 AND id <> $3", [storeId, wanted, userId]);
  if (holder) {
    if (holder.auth_source !== "local") {
      // Two company accounts with one name (an old account left behind): keep both working.
      return db.query("UPDATE users SET username = $2 WHERE id = $1 AND username IS NULL", [userId, await freeUsername(db, storeId, wanted, userId)]);
    }
    await db.query("UPDATE users SET username = $2 WHERE id = $1", [holder.id, await freeUsername(db, storeId, wanted, holder.id, 1)]);
  }
  await db.query("UPDATE users SET username = $2 WHERE id = $1", [userId, wanted]);
}

/** Store accounts, and anyone else still without one, get a username from their email. */
export async function ensureUsername(db: Db, storeId: string, userId: string) {
  const row = await db.one<{ username: string | null; email: string }>("SELECT username, email FROM users WHERE id = $1", [userId]);
  if (!row || row.username) return;
  await db.query("UPDATE users SET username = $2 WHERE id = $1 AND username IS NULL", [userId, await freeUsername(db, storeId, suggestUsername(row.email), userId)]);
}

export function profileRoutes(app: FastifyInstance, ctx: Ctx) {
  app.get("/api/v1/me/profile", async (req) => {
    const u = requireUser(req);
    await ensureUsername(ctx.db, u.storeId, u.id);
    const row = (await ctx.db.one<{ name: string | null; email: string; username: string | null; team: string | null; profile_done_at: string | null; auth_source: string }>(
      "SELECT name, email, username, team, profile_done_at, auth_source FROM users WHERE id = $1", [u.id]))!;
    // Suggestions only: teams admins set up, and teams other people have entered.
    const teams = await ctx.db.query<{ name: string }>(
      `SELECT name FROM (SELECT name FROM teams WHERE store_id = $1
                         UNION SELECT team AS name FROM users WHERE store_id = $1 AND team IS NOT NULL) t
        ORDER BY lower(name) LIMIT 200`, [u.storeId]);
    return {
      name: row.name,
      email: row.email,
      username: row.username,
      team: row.team,
      completed: !!row.profile_done_at,
      teams: teams.map((t) => t.name),
      // Where the username and email come from: the directory, single sign-on, or the store.
      authSource: row.auth_source,
    };
  });

  app.put("/api/v1/me/profile", async (req) => {
    const u = requireUser(req);
    if (u.via === "token") throw new HttpError(403, "Change your profile from the store, signed in");
    const body = Profile.parse(req.body);
    const row = await ctx.db.one<{ username: string | null }>(
      "UPDATE users SET name = $2, team = $3, profile_done_at = coalesce(profile_done_at, now()) WHERE id = $1 RETURNING username",
      [u.id, body.name, body.team],
    );
    return { ok: true, name: body.name, username: row?.username ?? null, team: body.team };
  });
}
