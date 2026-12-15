import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { type Ctx, HttpError, PERMISSIONS, PERMISSION_KEYS, requireUser } from "./http.js";

/*
 * Custom roles. The three built-in levels stay (member, publisher, admin); an admin defines roles on top, each a
 * name and a set of responsibilities from PERMISSIONS, and gives them to people. A role can also be the approver
 * of a stage in an approval flow. Only admins manage roles, so nobody can give themselves more.
 */

const RoleBody = z.object({
  name: z.string().trim().min(1, "Give the role a name").max(60),
  description: z.string().trim().max(300).default(""),
  permissions: z.array(z.string()).max(PERMISSION_KEYS.length).default([])
    .refine((list) => list.every((p) => PERMISSION_KEYS.includes(p)), "Unknown responsibility"),
});
const Ids = z.object({ ids: z.array(z.uuid()).max(5000) });

export interface RoleRow { id: string; name: string; description: string; permissions: string[] }

/** Where approval flows name this role as a stage's approvers (they must be changed before it can go). */
async function flowsUsingRole(ctx: Ctx, storeId: string, roleId: string): Promise<string[]> {
  const rows = await ctx.db.query<{ name: string }>(
    `SELECT name FROM approval_flows WHERE store_id = $1
        AND EXISTS (SELECT 1 FROM jsonb_array_elements(stages) s WHERE s->'approvers'->>'kind' = 'role' AND s->'approvers'->>'id' = $2)
      ORDER BY lower(name)`,
    [storeId, roleId],
  );
  return rows.map((r) => r.name);
}

export function roleRoutes(app: FastifyInstance, ctx: Ctx) {
  const dupe = (err: unknown) => {
    if (String((err as Error).message).includes("roles_name")) throw new HttpError(409, "A role with that name already exists");
    throw err;
  };
  const audit = (storeId: string, actorId: string, action: string, target: string, details: object) =>
    ctx.db.query(
      "INSERT INTO audit_events (store_id, actor_id, source, action, target, details, hash) VALUES ($1, $2, 'web', $3, $4, $5, md5($4 || now()::text))",
      [storeId, actorId, action, target, details],
    );

  app.get("/api/v1/roles/permissions", async (req) => {
    requireUser(req, "admin");
    return { items: PERMISSIONS };
  });

  app.get("/api/v1/roles", async (req) => {
    const u = requireUser(req, "admin");
    return {
      items: await ctx.db.query(
        `SELECT r.id, r.name, r.description, r.permissions,
                coalesce((SELECT json_agg(json_build_object('id', x.id, 'email', x.email, 'name', x.name) ORDER BY lower(coalesce(x.name, x.email)))
                            FROM user_roles ur JOIN users x ON x.id = ur.user_id WHERE ur.role_id = r.id), '[]') AS members
           FROM roles r WHERE r.store_id = $1 ORDER BY lower(r.name)`,
        [u.storeId],
      ),
    };
  });

  app.post("/api/v1/roles", async (req, reply) => {
    const u = requireUser(req, "admin");
    const body = RoleBody.parse(req.body);
    const row = await ctx.db.one<RoleRow>(
      "INSERT INTO roles (store_id, name, description, permissions) VALUES ($1, $2, $3, $4) RETURNING id, name, description, permissions",
      [u.storeId, body.name, body.description, [...new Set(body.permissions)]],
    ).catch(dupe);
    await audit(u.storeId, u.id, "role.create", body.name, { permissions: body.permissions });
    return reply.code(201).send(row);
  });

  app.patch<{ Params: { id: string } }>("/api/v1/roles/:id", async (req) => {
    const u = requireUser(req, "admin");
    const body = RoleBody.partial().parse(req.body);
    const row = await ctx.db.one<RoleRow>(
      `UPDATE roles SET name = coalesce($3, name), description = coalesce($4, description), permissions = coalesce($5, permissions), updated_at = now()
        WHERE id = $1 AND store_id = $2 RETURNING id, name, description, permissions`,
      [req.params.id, u.storeId, body.name ?? null, body.description ?? null, body.permissions ? [...new Set(body.permissions)] : null],
    ).catch(dupe);
    if (!row) throw new HttpError(404, "Role not found");
    await audit(u.storeId, u.id, "role.update", row.name, body);
    return row;
  });

  app.delete<{ Params: { id: string } }>("/api/v1/roles/:id", async (req) => {
    const u = requireUser(req, "admin");
    const flows = await flowsUsingRole(ctx, u.storeId, req.params.id);
    if (flows.length) throw new HttpError(409, `Approval flows use this role: ${flows.join(", ")}. Choose other approvers there first.`);
    const row = await ctx.db.one<{ name: string }>("DELETE FROM roles WHERE id = $1 AND store_id = $2 RETURNING name", [req.params.id, u.storeId]);
    if (!row) throw new HttpError(404, "Role not found");
    await audit(u.storeId, u.id, "role.delete", row.name, {});
    return { ok: true };
  });

  /** Sets who holds a role: the complete list of people. */
  app.put<{ Params: { id: string } }>("/api/v1/roles/:id/members", async (req) => {
    const u = requireUser(req, "admin");
    const { ids } = Ids.parse(req.body);
    const role = await ctx.db.one<{ name: string }>("SELECT name FROM roles WHERE id = $1 AND store_id = $2", [req.params.id, u.storeId]);
    if (!role) throw new HttpError(404, "Role not found");
    await ctx.db.tx(async (db) => {
      const known = await db.query<{ id: string }>("SELECT id FROM users WHERE store_id = $1 AND id = ANY($2)", [u.storeId, ids]);
      if (known.length !== new Set(ids).size) throw new HttpError(422, "Some of those people aren't in this store");
      await db.query("DELETE FROM user_roles WHERE role_id = $1 AND NOT (user_id = ANY($2))", [req.params.id, ids]);
      for (const id of new Set(ids)) {
        await db.query("INSERT INTO user_roles (user_id, role_id, granted_by) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [id, req.params.id, u.id]);
      }
    });
    await audit(u.storeId, u.id, "role.members", role.name, { count: new Set(ids).size });
    return { ok: true };
  });

  /** Sets a person's roles: the complete list. Used by the People page. */
  app.put<{ Params: { id: string } }>("/api/v1/users/:id/roles", async (req) => {
    const u = requireUser(req, "admin");
    const { ids } = Ids.parse(req.body);
    const person = await ctx.db.one<{ email: string }>("SELECT email FROM users WHERE id = $1 AND store_id = $2", [req.params.id, u.storeId]);
    if (!person) throw new HttpError(404, "Person not found");
    await ctx.db.tx(async (db) => {
      const known = await db.query<{ id: string }>("SELECT id FROM roles WHERE store_id = $1 AND id = ANY($2)", [u.storeId, ids]);
      if (known.length !== new Set(ids).size) throw new HttpError(422, "Unknown role");
      await db.query("DELETE FROM user_roles WHERE user_id = $1 AND NOT (role_id = ANY($2))", [req.params.id, ids]);
      for (const id of new Set(ids)) {
        await db.query("INSERT INTO user_roles (user_id, role_id, granted_by) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING", [req.params.id, id, u.id]);
      }
    });
    await audit(u.storeId, u.id, "user.roles", person.email, { roles: ids.length });
    return { ok: true };
  });
}
