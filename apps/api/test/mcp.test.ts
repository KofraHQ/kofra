import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { freshApp, setupStore, userAgent } from "./helpers.js";

// The MCP server in integrations/mcp, run as an MCP client would run it, against a real store.
const SERVER = fileURLToPath(new URL("../../../integrations/mcp/kofra-mcp.mjs", import.meta.url));

class Client {
  private next = 1;
  private buf = "";
  private waiting = new Map<number, (m: Record<string, unknown>) => void>();
  constructor(readonly proc: ChildProcessWithoutNullStreams) {
    proc.stdout.setEncoding("utf8");
    proc.stdout.on("data", (chunk: string) => {
      this.buf += chunk;
      let i;
      while ((i = this.buf.indexOf("\n")) >= 0) {
        const line = this.buf.slice(0, i);
        this.buf = this.buf.slice(i + 1);
        const msg = JSON.parse(line);
        this.waiting.get(msg.id)?.(msg);
        this.waiting.delete(msg.id);
      }
    });
  }
  request(method: string, params?: unknown): Promise<Record<string, any>> {
    const id = this.next++;
    return new Promise((resolve) => {
      this.waiting.set(id, resolve);
      this.proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
    });
  }
  notify(method: string) {
    this.proc.stdin.write(JSON.stringify({ jsonrpc: "2.0", method }) + "\n");
  }
  async call(name: string, args: Record<string, unknown> = {}) {
    const r = await this.request("tools/call", { name, arguments: args });
    return r.result as { content: Array<{ text: string }>; structuredContent?: any; isError: boolean };
  }
}

const procs: ChildProcessWithoutNullStreams[] = [];
afterEach(() => { for (const p of procs.splice(0)) p.kill(); });

function start(env: Record<string, string>) {
  const proc = spawn(process.execPath, [SERVER], { env: { PATH: process.env.PATH ?? "", ...env }, stdio: ["pipe", "pipe", "pipe"] });
  procs.push(proc);
  return new Client(proc);
}

describe("Kofra MCP server", () => {
  it("lists its tools and explains a missing setting instead of failing", async () => {
    const c = start({});
    const init = await c.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
    expect(init.result.protocolVersion).toBe("2025-06-18");
    expect(init.result.serverInfo.name).toBe("kofra");
    c.notify("notifications/initialized");
    const tools = (await c.request("tools/list")).result.tools.map((t: { name: string }) => t.name);
    expect(tools).toEqual(["kofra_store_info", "kofra_search_apps", "kofra_get_app", "kofra_create_app", "kofra_publish_release", "kofra_release_status"]);
    const r = await c.call("kofra_store_info");
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toMatch(/KOFRA_URL/);
    expect((await c.request("no/such/method")).error.code).toBe(-32601);
  });

  it("creates an app, publishes a release from local files and reports where it stands", async () => {
    const { app } = await freshApp();
    const admin = await setupStore(app);
    const pub = await userAgent(app, admin, "pub@example.com", "publisher");
    const token = (await pub.post("/api/v1/tokens", { name: "MCP" })).json().token as string;
    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    try {
      const dir = mkdtempSync(join(tmpdir(), "kofra-mcp-"));
      writeFileSync(join(dir, "tool-1.0.0.zip"), "PK\u0005\u0006" + "\0".repeat(18));
      const c = start({ KOFRA_URL: address + "/", KOFRA_TOKEN: token, KOFRA_WORKDIR: dir });
      await c.request("initialize", { protocolVersion: "2099-01-01", capabilities: {}, clientInfo: { name: "test", version: "1" } });

      const info = await c.call("kofra_store_info");
      expect(info.isError).toBe(false);
      expect(info.content[0]!.text).toContain("Acme Tools");

      const created = await c.call("kofra_create_app", { slug: "fleet-tool", name: "Fleet tool", type: "generic", summary: "Flashes the fleet" });
      expect(created.isError, created.content[0]!.text).toBe(false);

      const mine = await c.call("kofra_search_apps", { mine: true });
      expect(mine.structuredContent.items.map((a: { slug: string }) => a.slug)).toEqual(["fleet-tool"]);

      const missing = await c.call("kofra_publish_release", { slug: "fleet-tool", version: "1.0.0", files: ["nope.zip"] });
      expect(missing.isError).toBe(true);
      expect(missing.content[0]!.text).toMatch(/no file at/);

      const published = await c.call("kofra_publish_release", { slug: "fleet-tool", version: "v1.0.0", files: ["tool-1.0.0.zip"], notes: "First" });
      expect(published.isError, published.content[0]!.text).toBe(false);
      const { id, state, version } = published.structuredContent;
      expect(version).toBe("1.0.0");
      expect(["published", "in_review"]).toContain(state);

      const again = await c.call("kofra_publish_release", { slug: "fleet-tool", version: "1.0.0", files: ["tool-1.0.0.zip"] });
      expect(again.isError).toBe(true);
      expect(again.content[0]!.text).toMatch(/409/);

      const detail = await c.call("kofra_get_app", { slug: "fleet-tool" });
      expect(detail.structuredContent.releases[0]).toMatchObject({ version: "1.0.0", files: ["tool-1.0.0.zip"] });

      const status = await c.call("kofra_release_status", { releaseId: id });
      expect(status.isError, status.content[0]!.text).toBe(false);
      expect(status.structuredContent.state).toBe(state);

      // The store records where the release came from.
      const audit = (await admin.get("/api/v1/apps/fleet-tool")).json();
      expect(audit.releases[0].source).toBe("mcp");

      const bad = start({ KOFRA_URL: address, KOFRA_TOKEN: "kfr_wrong" });
      const denied = await bad.call("kofra_search_apps", { mine: true });
      expect(denied.isError).toBe(true);
      expect(denied.content[0]!.text).toMatch(/401/);
    } finally {
      await app.close();
    }
  });
});
