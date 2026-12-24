import { describe, expect, it } from "vitest";
import { mailIdle } from "../src/mail.js";
import { applyFalseAlarms, fingerprint } from "../src/scan-marks.js";
import { writeZip } from "../src/zip.js";
import { type Agent, freshApp, setupStore, userAgent } from "./helpers.js";

/* False alarms in code scans: reviewers mark findings that aren't real problems, so they stop blocking releases. */

const zip = (files: Record<string, string>) => writeZip(Object.entries(files).map(([name, text]) => ({ name, data: Buffer.from(text) })));
// The test scanner reports a hard-coded password and eval as High, and a private key as Critical.
const BAD = { "src/config.js": 'const db = { password: "hunter22" };\nmodule.exports = db;\n', "src/run.js": "eval(input);\n" };
const KEY = { ...BAD, "src/keys.js": "const key = `-----BEGIN RSA PRIVATE KEY-----`;\n" };
const MOVED = { ...BAD, "src/config.js": '\n\n\n\n\nconst db = { password: "hunter22" };\nmodule.exports = db;\n' };
const CHANGED = { ...BAD, "src/config.js": 'const db = { password: "hunter22" };\nmodule.exports = { db, other: db };\n' };

function release(version: string, source: Record<string, string>) {
  const fd = new FormData();
  fd.append("version", version);
  fd.append("files", new Blob(["installer bytes"]), "tool-setup.msi");
  fd.append("sourceArchive", new Blob([new Uint8Array(zip(source))]), "tool-src.zip");
  return fd;
}

async function setup() {
  const t = await freshApp();
  const admin = await setupStore(t.app);
  const dev = await userAgent(t.app, admin, "dev@example.com", "publisher");
  expect((await dev.post("/api/v1/apps", { slug: "tool", name: "Flash Tool", type: "windows", summary: "Flashes boards" })).statusCode).toBe(201);
  expect((await admin.put("/api/v1/admin/scanner", { enabled: true, provider: "test", rule: { critical: 0, high: 0, medium: null, low: null } })).statusCode).toBe(200);
  const reviewer = await userAgent(t.app, admin, "rev@example.com", "member");
  const role = (await admin.post("/api/v1/roles", { name: "Reviewer", permissions: ["releases.review"] })).json();
  const rid = (await admin.get("/api/v1/users")).json().items.find((x: { email: string }) => x.email === "rev@example.com").id;
  await admin.put(`/api/v1/users/${rid}/roles`, { ids: [role.id] });
  const member = await userAgent(t.app, admin, "member@example.com", "member");
  return { ...t, admin, dev, reviewer, member };
}

async function send(dev: Agent, version: string, source: Record<string, string>) {
  const r = await dev.post("/api/v1/apps/tool/releases", release(version, source));
  expect(r.statusCode).toBe(201);
  await mailIdle();
  return r.json().id as string;
}

const report = async (a: Agent, id: string) => (await a.get(`/api/v1/releases/${id}/scan`)).json();
const finding = (r: { scan: { issues: Array<{ category: string; key: string }> } }, kind: string) => r.scan.issues.find((i) => i.category.startsWith(kind))!;
const REASON = "The test fixture's password is a placeholder, never deployed.";

describe("false alarms", () => {
  it("lets a reviewer mark findings with a reason, so a release blocked only by false alarms passes", async () => {
    const { admin, dev, reviewer, member } = await setup();
    const id = await send(dev, "1.0.0", BAD);
    let r = await report(reviewer, id);
    expect(r).toMatchObject({ state: "scan_failed", scan: { counts: { high: 2 }, counted: { high: 2 }, falseAlarms: 0, canMarkFalseAlarms: true } });
    const pw = finding(r, "Password Management");
    const ev = finding(r, "Dynamic Code");

    // The publisher can't mark findings in their own app, members can't mark at all, and a reason is needed.
    expect((await report(dev, id)).scan.canMarkFalseAlarms).toBe(false);
    expect((await dev.post(`/api/v1/releases/${id}/scan/false-alarms`, { key: pw.key, reason: REASON })).statusCode).toBe(403);
    expect((await member.post(`/api/v1/releases/${id}/scan/false-alarms`, { key: pw.key, reason: REASON })).statusCode).toBe(403);
    expect((await reviewer.post(`/api/v1/releases/${id}/scan/false-alarms`, { key: pw.key, reason: "fine" })).statusCode).toBe(422);

    const one = await reviewer.post(`/api/v1/releases/${id}/scan/false-alarms`, { key: pw.key, reason: REASON });
    expect(one.statusCode).toBe(200);
    expect(one.json().scan).toMatchObject({ status: "failed", counts: { high: 2 }, counted: { high: 1 }, falseAlarms: 1 });
    expect(one.json().scan.issues.find((i: { key: string }) => i.key === pw.key)).toMatchObject({ falseAlarm: { reason: REASON, markedBy: "rev@example.com" } });
    expect((await report(dev, id)).state).toBe("scan_failed");

    // Marking the other one lets the release go on to review. Both findings stay in the report.
    await reviewer.post(`/api/v1/releases/${id}/scan/false-alarms`, { key: ev.key, reason: "Input here is a constant set by the build script." });
    r = await report(dev, id);
    expect(r).toMatchObject({ state: "in_review", scan: { status: "passed", counts: { high: 2 }, counted: { high: 0 }, falseAlarms: 2 } });
    expect(r.scan.issues).toHaveLength(2);

    // Who marked what, when and why is in the audit log.
    const log = (await admin.get("/api/v1/audit?action=scan.false_alarm")).json().items;
    expect(log[0]).toMatchObject({ action: "scan.false_alarm", target: "tool@1.0.0", actor: { email: "rev@example.com" } });
    expect(log.map((e: { details: { reason: string } }) => e.details.reason)).toContain(REASON);
    const csv = (await reviewer.get(`/api/v1/releases/${id}/scan/report.csv`)).body;
    expect(csv).toContain(REASON);
  });

  it("keeps marks in later scans of the app, but a new Critical still blocks, and changed code comes back for review", async () => {
    const { dev, reviewer } = await setup();
    const first = await send(dev, "1.0.0", BAD);
    const r = await report(reviewer, first);
    for (const i of r.scan.issues) await reviewer.post(`/api/v1/releases/${first}/scan/false-alarms`, { key: i.key, reason: REASON });

    // The same code, lines moved down: still marked, so it passes.
    const moved = await send(dev, "1.1.0", MOVED);
    expect(await report(dev, moved)).toMatchObject({ state: "in_review", scan: { counted: { high: 0 }, falseAlarms: 2 } });

    // A new Critical finding blocks the release even with the old ones marked.
    const key = await send(dev, "1.2.0", KEY);
    expect(await report(dev, key)).toMatchObject({ state: "scan_failed", scan: { counted: { critical: 1, high: 0 }, falseAlarms: 2 } });

    // The code next to a marked finding changed: the finding counts again until someone looks at it.
    const changed = await send(dev, "1.3.0", CHANGED);
    const c = await report(reviewer, changed);
    expect(c).toMatchObject({ state: "scan_failed", scan: { counted: { high: 1 }, falseAlarms: 1 } });
    const pw = finding(c, "Password Management") as { falseAlarmChanged?: { reason: string }; key: string };
    expect(pw.falseAlarmChanged).toMatchObject({ reason: REASON });
    // Marking it again, for the new code, lets it through.
    await reviewer.post(`/api/v1/releases/${changed}/scan/false-alarms`, { key: pw.key, reason: "Looked again: still a placeholder." });
    expect((await report(dev, changed)).state).toBe("in_review");
  });

  it("can undo a mark, lists releases stopped by the scan for reviewers, and records the undo", async () => {
    const { admin, dev, reviewer } = await setup();
    const id = await send(dev, "1.0.0", BAD);
    const blocked = (await reviewer.get("/api/v1/scans/blocked")).json().items;
    expect(blocked).toEqual([expect.objectContaining({ id, slug: "tool", version: "1.0.0", canMark: true, scan: expect.objectContaining({ counted: expect.objectContaining({ high: 2 }) }) })]);
    expect((await dev.get("/api/v1/scans/blocked")).statusCode).toBe(403);

    const pw = finding(await report(reviewer, id), "Password Management");
    await reviewer.post(`/api/v1/releases/${id}/scan/false-alarms`, { key: pw.key, reason: REASON });
    const undo = await reviewer.del(`/api/v1/releases/${id}/scan/false-alarms/${pw.key}`);
    expect(undo.statusCode).toBe(200);
    expect(undo.json().scan).toMatchObject({ counted: { high: 2 }, falseAlarms: 0 });
    expect((await reviewer.del(`/api/v1/releases/${id}/scan/false-alarms/${pw.key}`)).statusCode).toBe(404);
    const log = (await admin.get("/api/v1/audit?action=scan.false_alarm_undo")).json().items;
    expect(log[0]).toMatchObject({ actor: { email: "rev@example.com" }, details: { wasReason: REASON } });

    // A release that went to review on a mark stays there when the mark is undone; its report counts the finding again.
    for (const i of (await report(reviewer, id)).scan.issues) await reviewer.post(`/api/v1/releases/${id}/scan/false-alarms`, { key: i.key, reason: REASON });
    expect((await report(dev, id)).state).toBe("in_review");
    await reviewer.del(`/api/v1/releases/${id}/scan/false-alarms/${pw.key}`);
    expect(await report(dev, id)).toMatchObject({ state: "in_review", scan: { status: "failed", counted: { high: 1 } } });
  });
});

describe("finding fingerprints", () => {
  const f = (file: string, line: number) => ({ severity: "High", category: "SQL Injection", file, line });
  it("knows a finding by its line's text, follows archives with a top folder, and notices changes around it", () => {
    const a = fingerprint([f("src/db.js", 2)], zip({ "app-1/src/db.js": "a\nquery(x + y)\nb\n" }))[0]!;
    const moved = fingerprint([f("src/db.js", 4)], zip({ "app-1/src/db.js": "\n\na\nquery(x + y)\nb\n" }))[0]!;
    const near = fingerprint([f("src/db.js", 2)], zip({ "app-1/src/db.js": "a\nquery(x + y)\nc\n" }))[0]!;
    expect(a.key).toMatch(/^[0-9a-f]{40}$/);
    expect(moved.key).toBe(a.key);
    expect(near.key).toBe(a.key);
    expect(near.context).not.toBe(a.context);
    // Without the code, the line number stands in.
    expect(fingerprint([f("src/gone.js", 2)], undefined)[0]!).toMatchObject({ key: expect.stringMatching(/^[0-9a-f]{40}$/), context: "" });
  });

  it("takes marked findings off the counts", () => {
    const [x] = fingerprint([f("src/db.js", 2)], zip({ "src/db.js": "a\nquery(x + y)\nb\n" }));
    const marks = new Map([[x!.key!, { id: "1", key: x!.key!, context: x!.context!, reason: "r", markedAt: "", markedBy: null }]]);
    expect(applyFalseAlarms([x!], { critical: 0, high: 3, medium: 0, low: 0 }, marks)).toMatchObject({ counted: { high: 2 }, falseAlarms: 1 });
  });
});
