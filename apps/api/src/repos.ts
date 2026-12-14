import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { Ctx } from "./http.js";
import { HttpError } from "./http.js";
import { accessSql } from "./teams.js";
import { mustSignIn } from "./store.js";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
/** PEP 503: runs of `-`, `_` and `.` are one dash, and case doesn't matter. */
export const normalizeProject = (name: string) => name.toLowerCase().replace(/[-_.]+/g, "-");
const PY_FILE = /\.(whl|tar\.gz|zip)$/i;

/**
 * Package-manager views of the store. Apps that carry Python wheels or source files are served as a pip index
 * (PEP 503), so `pip install --index-url https://<token>@store/pypi/simple/ some-app` works. Access follows the
 * store's rules exactly, and every file is fetched through the normal download route, so installs are counted per person.
 */
export function repoRoutes(app: FastifyInstance, ctx: Ctx) {
  /** Package managers can't sign in through a page, so ask for a token with a basic-auth challenge. */
  async function who(req: FastifyRequest, reply: FastifyReply) {
    const store = await ctx.store();
    if (!store) throw new HttpError(503, "Store is not set up yet");
    if (!req.user && mustSignIn(ctx, store)) {
      reply.header("www-authenticate", 'Basic realm="Kofra", charset="UTF-8"');
      throw new HttpError(401, "Sign in first", "Use an API token as the password, with any user name.");
    }
    return { user: req.user, store };
  }

  const page = (title: string, body: string) =>
    `<!DOCTYPE html>\n<html><head><meta charset="utf-8"><meta name="pypi:repository-version" content="1.0"><title>${esc(title)}</title></head>\n<body>\n${body}\n</body></html>\n`;

  app.get("/pypi/simple", (_req, reply) => reply.redirect("/pypi/simple/", 301));
  app.get("/pypi/simple/", async (req, reply) => {
    const { user, store } = await who(req, reply);
    const params: unknown[] = [store.id];
    const rows = await ctx.db.query<{ slug: string }>(
      `SELECT DISTINCT a.slug FROM apps a JOIN releases r ON r.app_id = a.id AND r.state IN ('published', 'deprecated')
         JOIN artifacts f ON f.release_id = r.id AND f.file_name ~* '\\.(whl|tar\\.gz|zip)$'
        WHERE a.store_id = $1 AND a.archived_at IS NULL AND ${accessSql(user, params)} ORDER BY a.slug`, params);
    return reply.type("text/html; charset=utf-8").header("cache-control", "private, no-cache").send(
      page("Simple index", rows.map((r) => `<a href="/pypi/simple/${esc(normalizeProject(r.slug))}/">${esc(r.slug)}</a><br>`).join("\n")));
  });

  app.get<{ Params: { project: string } }>("/pypi/simple/:project", (req, reply) => reply.redirect(`/pypi/simple/${encodeURIComponent(req.params.project)}/`, 301));
  app.get<{ Params: { project: string } }>("/pypi/simple/:project/", async (req, reply) => {
    const { user, store } = await who(req, reply);
    const params: unknown[] = [store.id, normalizeProject(req.params.project)];
    const rows = await ctx.db.query<{ id: string; file_name: string; sha256: string }>(
      `SELECT f.id, f.file_name, f.sha256
         FROM apps a JOIN releases r ON r.app_id = a.id AND r.state IN ('published', 'deprecated')
         JOIN artifacts f ON f.release_id = r.id AND f.file_name ~* '\\.(whl|tar\\.gz|zip)$'
        WHERE a.store_id = $1 AND a.archived_at IS NULL AND regexp_replace(lower(a.slug), '[-_.]+', '-', 'g') = $2 AND ${accessSql(user, params)}
        ORDER BY r.created_at, f.file_name`, params);
    if (!rows.length) throw new HttpError(404, "No such project");
    const links = rows.filter((r) => PY_FILE.test(r.file_name)).map((r) =>
      `<a href="/download/${r.id}/${encodeURIComponent(r.file_name)}#sha256=${r.sha256}">${esc(r.file_name)}</a><br>`);
    return reply.type("text/html; charset=utf-8").header("cache-control", "private, no-cache").send(
      page(`Links for ${req.params.project}`, `<h1>Links for ${esc(req.params.project)}</h1>\n${links.join("\n")}`));
  });
}
