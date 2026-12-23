import { describe, expect, it } from "vitest";
import { mailIdle } from "../src/mail.js";
import { type Agent, freshApp, releaseForm, setupStore, userAgent } from "./helpers.js";
import { secret } from "./secrets.js";

const WIN_APP = { slug: "vpn-client", name: "VPN Client", type: "windows", summary: "Connects to the office network", description: "Long text" };
const PY_APP = { slug: "log-tool", name: "Log Tool", type: "python", summary: "Reads logs", description: "Long text" };

async function idOf(admin: Agent, email: string): Promise<string> {
  return (await admin.get("/api/v1/users")).json().items.find((u: { email: string }) => u.email === email).id;
}

/** A store with a publisher, an IT team of two, a security role held by one person, and an outsider. */
async function store(policy: Record<string, unknown> = { reviewMode: "auto" }) {
  const { app, db } = await freshApp();
  const admin = await setupStore(app, policy);
  const pub = await userAgent(app, admin, "pub@example.com", "publisher");
  const it1 = await userAgent(app, admin, "it1@example.com", "member");
  const it2 = await userAgent(app, admin, "it2@example.com", "member");
  const sec = await userAgent(app, admin, "sec@example.com", "member");
  const outsider = await userAgent(app, admin, "out@example.com", "member");
  const team = (await admin.post("/api/v1/teams", { name: "IT" })).json();
  for (const email of ["it1@example.com", "it2@example.com"]) expect((await admin.post(`/api/v1/teams/${team.id}/members`, { email })).statusCode).toBe(201);
  const role = (await admin.post("/api/v1/roles", { name: "Security", description: "Checks installers", permissions: [] })).json();
  expect((await admin.put(`/api/v1/roles/${role.id}/members`, { ids: [await idOf(admin, "sec@example.com")] })).statusCode).toBe(200);
  expect((await pub.post("/api/v1/apps", WIN_APP)).statusCode).toBe(201);
  expect((await pub.post("/api/v1/apps", PY_APP)).statusCode).toBe(201);
  return { app, db, admin, pub, it1, it2, sec, outsider, team, role };
}

const twoStageFlow = (teamId: string, roleId: string, extra: Record<string, unknown> = {}) => ({
  name: "Desktop software",
  appTypes: ["windows", "macos"],
  appliesTo: "every-release",
  stages: [
    { name: "Security", approvers: { kind: "role", id: roleId }, required: 1 },
    { name: "IT", approvers: { kind: "team", id: teamId }, required: 2 },
  ],
  fields: [
    { key: "vendor", label: "Vendor", kind: "text", required: true },
    { key: "licence", label: "Licence", kind: "select", options: ["Free", "Paid"], required: true },
    { key: "homepage", label: "Vendor site", kind: "url" },
  ],
  ...extra,
});

describe("approval flows", () => {
  it("runs a release through every stage, recording who approved", async () => {
    const { admin, pub, it1, it2, sec, outsider, team, role } = await store();
    const flow = await admin.post("/api/v1/approval-flows", twoStageFlow(team.id, role.id));
    expect(flow.statusCode).toBe(201);

    // The publish form learns the flow and its questions.
    const preview = (await pub.get("/api/v1/approval-flows/preview?slug=vpn-client")).json();
    expect(preview.review).toBe(true);
    expect(preview.flow.stages.map((s: { approvers: string }) => s.approvers)).toEqual(["Role: Security", "Team: IT"]);
    expect(preview.flow.fields).toHaveLength(3);

    // Required details are enforced, choices and addresses checked.
    const missing = await pub.post("/api/v1/apps/vpn-client/releases", releaseForm("1.0.0", { "vpn.msi": "x" }));
    expect(missing.statusCode).toBe(422);
    expect(missing.body).toMatch(/Vendor/);
    const badChoice = await pub.post("/api/v1/apps/vpn-client/releases", releaseForm("1.0.0", { "vpn.msi": "x" }, { "detail:vendor": "Acme", "detail:licence": "Maybe" }));
    expect(badChoice.statusCode).toBe(422);
    const r = await pub.post("/api/v1/apps/vpn-client/releases", releaseForm("1.0.0", { "vpn.msi": "x" }, { "detail:vendor": "Acme", "detail:licence": "Paid", "detail:homepage": "https://acme.example.com" }));
    expect(r.statusCode).toBe(201);
    expect(r.json()).toMatchObject({ state: "in_review", approval: { flow: "Desktop software", stages: ["Security", "IT"] } });
    const id = r.json().id;

    // Only the security role sees it at stage one; IT and outsiders don't.
    expect((await it1.get("/api/v1/approvals")).json().items).toHaveLength(0);
    expect((await outsider.get("/api/v1/approvals")).json().items).toHaveLength(0);
    const secQueue = (await sec.get("/api/v1/approvals")).json().items;
    expect(secQueue).toHaveLength(1);
    expect(secQueue[0]).toMatchObject({ canDecide: true, stage: 0, details: [{ label: "Vendor", value: "Acme" }, { label: "Licence", value: "Paid" }, { label: "Vendor site", value: "https://acme.example.com" }] });
    expect((await sec.get("/api/v1/approvals/summary")).json()).toEqual({ waiting: 1, approver: true });
    expect((await outsider.get("/api/v1/approvals/summary")).json()).toEqual({ waiting: 0, approver: false });

    // Approvers can download the files of a release under review; others can't.
    const fileId = secQueue[0].files[0].id;
    expect((await sec.get(`/download/${fileId}`)).statusCode).toBe(200);
    expect((await outsider.get(`/download/${fileId}`)).statusCode).toBe(404);

    expect((await it1.post(`/api/v1/releases/${id}/approve`)).statusCode).toBe(403);
    expect((await sec.post(`/api/v1/releases/${id}/approve`, { comment: "Signed by the vendor" })).json()).toMatchObject({ state: "in_review", stage: 1 });

    // IT needs two different people.
    expect((await it1.post(`/api/v1/releases/${id}/approve`)).json()).toMatchObject({ state: "in_review", stage: 1 });
    expect((await it1.post(`/api/v1/releases/${id}/approve`)).statusCode).toBe(409);
    expect((await it2.post(`/api/v1/releases/${id}/approve`)).json()).toMatchObject({ state: "published" });

    const record = (await pub.get(`/api/v1/releases/${id}/approvals`)).json();
    expect(record.state).toBe("published");
    expect(record.decisions.map((d: { stageName: string; by: string; decision: string }) => `${d.stageName}:${d.by}:${d.decision}`))
      .toEqual(["Security:sec@example.com:approved", "IT:it1@example.com:approved", "IT:it2@example.com:approved"]);
    expect(record.decisions[0].comment).toBe("Signed by the vendor");
    expect((await outsider.get(`/api/v1/releases/${id}/approvals`)).statusCode).toBe(404);
  });

  it("sends a release back at any stage with a reason", async () => {
    const { admin, pub, sec, team, role } = await store();
    await admin.post("/api/v1/approval-flows", twoStageFlow(team.id, role.id, { fields: [] }));
    const id = (await pub.post("/api/v1/apps/vpn-client/releases", releaseForm("1.0.0", { "vpn.msi": "x" }))).json().id;
    expect((await sec.post(`/api/v1/releases/${id}/reject`, {})).statusCode).toBe(422);
    expect((await sec.post(`/api/v1/releases/${id}/reject`, { note: "Unsigned installer" })).json()).toMatchObject({ state: "rejected" });
    const detail = (await pub.get("/api/v1/apps/vpn-client")).json();
    expect(detail.releases[0]).toMatchObject({ state: "rejected", reviewNote: "Unsigned installer" });
    expect((await sec.post(`/api/v1/releases/${id}/approve`)).statusCode).toBe(409);
  });

  it("refuses self-approval, and lets admins step in only when the flow allows it", async () => {
    const { admin, pub, team, role, db } = await store();
    const flow = (await admin.post("/api/v1/approval-flows", twoStageFlow(team.id, role.id, { fields: [], adminsOverride: false }))).json();
    // The publisher holds the security role too, but can't approve their own release.
    const pubId = await idOf(admin, "pub@example.com");
    await admin.put(`/api/v1/roles/${role.id}/members`, { ids: [pubId, await idOf(admin, "sec@example.com")] });
    const id = (await pub.post("/api/v1/apps/vpn-client/releases", releaseForm("1.0.0", { "vpn.msi": "x" }))).json().id;
    expect((await pub.post(`/api/v1/releases/${id}/approve`)).statusCode).toBe(403);
    expect((await admin.post(`/api/v1/releases/${id}/approve`)).statusCode).toBe(403);

    await admin.put(`/api/v1/approval-flows/${flow.id}`, twoStageFlow(team.id, role.id, { fields: [], adminsOverride: true }));
    // The release keeps the flow it was submitted with.
    expect((await admin.post(`/api/v1/releases/${id}/approve`)).statusCode).toBe(403);
    const id2 = (await pub.post("/api/v1/apps/vpn-client/releases", releaseForm("1.0.1", { "vpn.msi": "y" }))).json().id;
    expect((await admin.post(`/api/v1/releases/${id2}/approve`)).json()).toMatchObject({ stage: 1 });
    const rows = await db.query<{ as_admin: boolean }>("SELECT as_admin FROM release_approvals WHERE release_id = $1", [id2]);
    expect(rows).toEqual([{ as_admin: true }]);
  });

  it("falls back to the store's review setting for types without a flow, and to the default flow when there is one", async () => {
    const { admin, pub, sec, team, role } = await store({ reviewMode: "new-apps" });
    await admin.post("/api/v1/approval-flows", twoStageFlow(team.id, role.id, { fields: [] }));
    // python has no flow: the store review holds the first release for reviewers (admins).
    const r = (await pub.post("/api/v1/apps/log-tool/releases", releaseForm("1.0.0", { "log.whl": "x" }))).json();
    expect(r.state).toBe("in_review");
    // It's for the store's reviewers, not the security role.
    expect((await sec.get("/api/v1/approvals")).json().items).toHaveLength(0);
    expect((await sec.post(`/api/v1/releases/${r.id}/approve`)).statusCode).toBe(403);
    expect((await admin.post(`/api/v1/releases/${r.id}/approve`)).json()).toMatchObject({ state: "published" });

    // A default flow catches every other type.
    const def = await admin.post("/api/v1/approval-flows", { name: "Everything else", isDefault: true, stages: [{ name: "Security", approvers: { kind: "role", id: role.id } }] });
    expect(def.statusCode).toBe(201);
    expect((await admin.post("/api/v1/approval-flows", { name: "Another default", isDefault: true, stages: [{ name: "x", approvers: { kind: "reviewers" } }] })).statusCode).toBe(409);
    await pub.post("/api/v1/apps", { ...PY_APP, slug: "log-tool-2", name: "Log Tool 2" });
    const r2 = (await pub.post("/api/v1/apps/log-tool-2/releases", releaseForm("1.0.0", { "log.whl": "x" }))).json();
    expect((await sec.post(`/api/v1/releases/${r2.id}/approve`)).json()).toMatchObject({ state: "published" });
    // new-apps: later releases publish straight away.
    expect((await pub.post("/api/v1/apps/log-tool-2/releases", releaseForm("1.0.1", { "log.whl": "y" }))).json().state).toBe("published");
  });

  it("validates flows", async () => {
    const { admin, pub, team, role } = await store();
    expect((await admin.post("/api/v1/approval-flows", twoStageFlow(team.id, role.id))).statusCode).toBe(201);
    // windows already belongs to a flow.
    const clash = await admin.post("/api/v1/approval-flows", { ...twoStageFlow(team.id, role.id), name: "Other", appTypes: ["windows"] });
    expect(clash.statusCode).toBe(409);
    expect((await admin.post("/api/v1/approval-flows", { ...twoStageFlow(team.id, role.id), name: "Other", appTypes: [], stages: [] })).statusCode).toBe(422);
    expect((await admin.post("/api/v1/approval-flows", { name: "Ghost", stages: [{ name: "x", approvers: { kind: "team", id: "00000000-0000-4000-8000-000000000000" } }] })).statusCode).toBe(422);
    expect((await admin.post("/api/v1/approval-flows", { name: "Dupe keys", stages: [{ name: "x", approvers: { kind: "reviewers" } }], fields: [{ key: "a", label: "A" }, { key: "a", label: "B" }] })).statusCode).toBe(422);
    // A role used by a flow can't be deleted.
    expect((await admin.del(`/api/v1/roles/${role.id}`)).statusCode).toBe(409);
    // Only admins define flows.
    expect((await pub.get("/api/v1/approval-flows")).statusCode).toBe(403);
  });

  it("lets admins skip review unless the flow includes them", async () => {
    const { admin, team, role } = await store();
    const flow = (await admin.post("/api/v1/approval-flows", twoStageFlow(team.id, role.id, { fields: [] }))).json();
    await admin.post("/api/v1/apps", { ...WIN_APP, slug: "admin-app", name: "Admin App" });
    expect((await admin.post("/api/v1/apps/admin-app/releases", releaseForm("1.0.0", { "a.msi": "x" }))).json().state).toBe("published");
    await admin.put(`/api/v1/approval-flows/${flow.id}`, twoStageFlow(team.id, role.id, { fields: [], includeAdmins: true }));
    expect((await admin.post("/api/v1/apps/admin-app/releases", releaseForm("1.0.1", { "a.msi": "y" }))).json().state).toBe("in_review");
  });

  it("emails the next stage's approvers and the publisher", async () => {
    const sent: Array<{ to: string; subject: string }> = [];
    const { app, db } = await freshApp({}, { mailTransport: () => ({ sendMail: async (m: { to: string; subject: string }) => { sent.push({ to: m.to, subject: m.subject }); } }) });
    const admin = await setupStore(app, { reviewMode: "auto" });
    expect((await admin.put("/api/v1/admin/smtp", { host: "smtp.example.com", port: 587, security: "starttls", from: "store@example.com" })).statusCode).toBe(200);
    const pub = await userAgent(app, admin, "pub@example.com", "publisher");
    const sec = await userAgent(app, admin, "sec@example.com", "member");
    const role = (await admin.post("/api/v1/roles", { name: "Security", permissions: [] })).json();
    await admin.put(`/api/v1/roles/${role.id}/members`, { ids: [await idOf(admin, "sec@example.com")] });
    await admin.post("/api/v1/approval-flows", { name: "Desktop", appTypes: ["windows"], stages: [{ name: "Security", approvers: { kind: "role", id: role.id } }] });
    await pub.post("/api/v1/apps", WIN_APP);
    const id = (await pub.post("/api/v1/apps/vpn-client/releases", releaseForm("1.0.0", { "vpn.msi": "x" }))).json().id;
    await mailIdle();
    expect(sent).toEqual([{ to: "sec@example.com", subject: "Approval needed: VPN Client 1.0.0" }]);
    await sec.post(`/api/v1/releases/${id}/approve`);
    await mailIdle();
    expect(sent[1]).toEqual({ to: "pub@example.com", subject: "VPN Client 1.0.0 is published" });
    void db;
  });
});

describe("custom roles", () => {
  it("gives people responsibilities without making them admins", async () => {
    const { app } = await freshApp();
    const admin = await setupStore(app, { reviewMode: "every-release" });
    const pub = await userAgent(app, admin, "pub@example.com", "publisher");
    const lead = await userAgent(app, admin, "lead@example.com", "member");
    await pub.post("/api/v1/apps", PY_APP);

    expect((await lead.get("/api/v1/releases")).statusCode).toBe(403);
    expect((await lead.get("/api/v1/users")).statusCode).toBe(403);
    expect((await lead.get("/api/v1/auth/session")).json().user).toMatchObject({ permissions: [], roles: [], approver: false });

    expect((await admin.post("/api/v1/roles", { name: "Bad", permissions: ["settings.edit"] })).statusCode).toBe(422);
    const role = (await admin.post("/api/v1/roles", { name: "Release lead", permissions: ["releases.review", "people.manage", "announcements.manage"] })).json();
    expect((await admin.post("/api/v1/roles", { name: "release LEAD", permissions: [] })).statusCode).toBe(409);
    expect((await lead.post("/api/v1/roles", { name: "Mine", permissions: [] })).statusCode).toBe(403);
    const leadId = (await admin.get("/api/v1/users")).json().items.find((u: { email: string }) => u.email === "lead@example.com").id;
    expect((await admin.put(`/api/v1/users/${leadId}/roles`, { ids: [role.id] })).statusCode).toBe(200);

    const session = (await lead.get("/api/v1/auth/session")).json().user;
    expect(session.permissions.sort()).toEqual(["announcements.manage", "people.manage", "releases.review"]);
    expect(session.roles).toEqual([{ id: role.id, name: "Release lead" }]);
    expect(session.approver).toBe(true);
    expect((await admin.get("/api/v1/auth/session")).json().user.permissions.length).toBeGreaterThan(5);

    // Reviews releases.
    const r = (await pub.post("/api/v1/apps/log-tool/releases", releaseForm("1.0.0", { "log.whl": "x" }))).json();
    expect((await lead.get("/api/v1/releases")).json().items).toHaveLength(1);
    expect((await lead.post(`/api/v1/releases/${r.id}/approve`)).json().state).toBe("published");

    // Manages people, but not admins, and can't give out admin.
    const users = (await lead.get("/api/v1/users")).json();
    expect(users.canManageAdmins).toBe(false);
    expect(users.items.find((u: { email: string }) => u.email === "lead@example.com").roles).toEqual([{ id: role.id, name: "Release lead" }]);
    const pubId = users.items.find((u: { email: string }) => u.email === "pub@example.com").id;
    const adminId = users.items.find((u: { role: string }) => u.role === "admin").id;
    expect((await lead.patch(`/api/v1/users/${pubId}`, { role: "member" })).statusCode).toBe(200);
    expect((await lead.patch(`/api/v1/users/${pubId}`, { role: "admin" })).statusCode).toBe(403);
    expect((await lead.patch(`/api/v1/users/${adminId}`, { status: "disabled" })).statusCode).toBe(403);
    expect((await lead.post("/api/v1/users", { email: "new@example.com", password: secret("user"), role: "admin" })).statusCode).toBe(403);
    expect((await lead.post("/api/v1/users", { email: "new@example.com", password: secret("user") })).statusCode).toBe(201);
    // Roles stay with admins.
    expect((await lead.put(`/api/v1/users/${pubId}/roles`, { ids: [role.id] })).statusCode).toBe(403);
    // Not withdrawals: that's a separate responsibility.
    expect((await lead.post(`/api/v1/releases/${r.id}/yank`)).statusCode).toBe(403);
    // Announcements are open to them; settings aren't.
    expect((await lead.get("/api/v1/announcements")).statusCode).toBe(200);
    expect((await lead.get("/api/v1/approval-flows")).statusCode).toBe(403);

    // Removing the role takes it all back.
    expect((await admin.del(`/api/v1/roles/${role.id}`)).statusCode).toBe(200);
    expect((await lead.get("/api/v1/releases")).statusCode).toBe(403);
  });
});
