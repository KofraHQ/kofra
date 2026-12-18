import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { ZodError, type ZodType } from "zod";
import type { Config } from "./config.js";
import type { Db } from "./db.js";
import type { Secrets } from "./secrets.js";
import type { Storage } from "./storage.js";

export type Role = "admin" | "publisher" | "member";

export interface CurrentUser {
  id: string;
  storeId: string;
  email: string;
  name: string | null;
  role: Role;
  via: "session" | "token";
  sessionId?: string;
  scopes?: string[];
  /** The API token the request was made with, when via is "token". */
  tokenId?: string;
  /** Responsibilities from the custom roles this person holds (admins have all of them anyway). */
  permissions?: string[];
}

/**
 * The responsibilities a custom role can carry. Each opens one part of the admin area to people who aren't admins.
 * Store and server settings, roles, approval flows and updates stay with admins, so nobody can give themselves more.
 */
export const PERMISSIONS = [
  { key: "releases.review", label: "Review releases", help: "Sees the review queue and approves or sends back releases at stages for the store's reviewers." },
  { key: "releases.withdraw", label: "Withdraw releases", help: "Takes a published release out of the store." },
  { key: "apps.manage", label: "Manage every app", help: "Edits any app's listing, screenshots, visibility and releases, not only their own." },
  { key: "insights.view", label: "See every app's insights", help: "Downloads, installs, usage and crash reports for all apps." },
  { key: "people.manage", label: "Manage people", help: "Adds people, and changes members and publishers. Can't make admins or give roles." },
  { key: "teams.manage", label: "Manage teams", help: "Creates teams and chooses their members." },
  { key: "developers.review", label: "Decide developer requests", help: "Approves or declines requests to become a publisher." },
  { key: "access.review", label: "Decide access requests", help: "Approves or declines requests to see private apps, for every app." },
  { key: "announcements.manage", label: "Send announcements", help: "Writes announcements and sends them to everyone." },
  { key: "audit.view", label: "See the audit log", help: "Reads and exports the record of sign-ins and changes made in the store." },
] as const;
export type Permission = (typeof PERMISSIONS)[number]["key"];
export const PERMISSION_KEYS: string[] = PERMISSIONS.map((p) => p.key);

export interface StoreRow {
  id: string;
  slug: string;
  name: string;
  domain: string | null;
  settings: Record<string, unknown>;
  theme: Record<string, unknown>;
  policy: Record<string, unknown>;
}

export interface Ctx {
  db: Db;
  config: Config;
  storage: Storage;
  secrets: Secrets;
  store(): Promise<StoreRow | undefined>;
  invalidateStore(): void;
  /** Runs after first-run setup, before the response (demo mode seeds the catalogue here). */
  afterSetup?: () => Promise<void>;
  /** Replaces the SMTP client; tests use it to capture email. */
  mailTransport?: import("./mail.js").TransportFactory;
  /** Replaces fetch for calls to the single sign-on provider; tests use it. */
  fetch?: typeof fetch;
  log?: { warn(obj: object, msg: string): void };
}

declare module "fastify" {
  interface FastifyRequest {
    user?: CurrentUser;
  }
}

export class HttpError extends Error {
  constructor(public status: number, public title: string, public detail?: unknown) {
    super(title);
  }
}

export const PROBLEM = "application/problem+json";

export function sendProblem(reply: FastifyReply, status: number, title: string, detail?: unknown) {
  return reply.code(status).type(PROBLEM).send({ type: "about:blank", title, status, detail });
}

export function installErrorHandler(app: FastifyInstance) {
  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) return sendProblem(reply, err.status, err.title, err.detail);
    if (err instanceof ZodError) return sendProblem(reply, 422, "Invalid request", err.issues);
    const e = err as { statusCode?: number; code?: string; message: string };
    if (e.code === "FST_REQ_FILE_TOO_LARGE" || e.code === "FST_FILES_LIMIT") return sendProblem(reply, 413, "File too large");
    if (e.statusCode && e.statusCode < 500) return sendProblem(reply, e.statusCode, e.message);
    req.log.error(err);
    return sendProblem(reply, 500, "Something went wrong");
  });
  app.setNotFoundHandler((req, reply) => sendProblem(reply, 404, `No route for ${req.method} ${req.url.split("?")[0]}`));
}

export function parse<T>(schema: ZodType<T>, value: unknown): T {
  return schema.parse(value);
}

const RANK: Record<Role, number> = { member: 0, publisher: 1, admin: 2 };

/** Throws 401 when nobody is signed in, 403 when the role is too low. */
export function requireUser(req: FastifyRequest, role: Role = "member"): CurrentUser {
  if (!req.user) throw new HttpError(401, "Sign in required");
  if (RANK[req.user.role] < RANK[role]) throw new HttpError(403, "You don't have permission to do that");
  // Tokens are for publishing from scripts and CI. Admin actions need a signed-in person, so a
  // leaked token from an admin can't change settings, people or reviews.
  if (role === "admin" && req.user.via === "token") throw new HttpError(403, "API tokens can't be used for admin actions. Sign in instead.");
  return req.user;
}


/** Whether this person holds a responsibility: admins hold every one. API tokens never do; responsibilities need a signed-in person. */
export function can(user: CurrentUser | undefined, permission: Permission): boolean {
  if (!user || user.via === "token") return false;
  return user.role === "admin" || !!user.permissions?.includes(permission);
}

/** Throws unless the signed-in person is an admin or holds the responsibility through a role. */
export function requirePermission(req: FastifyRequest, permission: Permission): CurrentUser {
  const user = requireUser(req);
  if (user.via === "token") throw new HttpError(403, "API tokens can't be used for this. Sign in instead.");
  if (!can(user, permission)) throw new HttpError(403, "You don't have permission to do that");
  return user;
}

/** For pages publishers use that a responsibility opens to anyone holding it (teams, access requests). */
export function requirePublisherOr(req: FastifyRequest, permission: Permission): CurrentUser {
  const user = requireUser(req);
  return can(user, permission) ? user : requireUser(req, "publisher");
}

export function requireScope(user: CurrentUser, scope: string) {
  if (user.via === "token" && !user.scopes?.includes(scope)) throw new HttpError(403, `This token lacks the "${scope}" scope`);
}
