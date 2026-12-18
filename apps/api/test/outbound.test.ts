import { describe, expect, it } from "vitest";
import { outboundUrl } from "../src/outbound.js";

const blocked = (u: string) => { try { outboundUrl(u, "Test"); return false; } catch { return true; } };

describe("addresses the server calls", () => {
  it("allows public, internal and local hosts, so on-prem GitLab, SSC and a local Ollama keep working", () => {
    expect(outboundUrl(" https://gitlab.example.com/ ", "GitLab")).toBe("https://gitlab.example.com");
    expect(outboundUrl(`https://ssc.example/ssc${"/".repeat(50_000)}`, "SSC")).toBe("https://ssc.example/ssc");
    for (const u of ["https://ssc.corp.local/ssc", "http://10.20.30.40:8080", "http://192.168.1.5", "http://127.0.0.1:11434/v1", "http://localhost:11434/v1", "http://[::1]:11434", "https://[2001:db8::1]"]) {
      expect(blocked(u), u).toBe(false);
    }
  });

  it("refuses cloud metadata, link-local, multicast and unspecified addresses, however they're written", () => {
    for (const u of [
      "http://169.254.169.254/latest/meta-data", "http://2852039166/", "http://0xa9fea9fe/", "http://169.254.0.1", "http://0.0.0.0:80",
      "http://224.0.0.1", "http://metadata.google.internal/computeMetadata/v1", "http://METADATA.google.internal./",
      "http://[fe80::1]", "http://[::]", "http://[ff02::1]", "http://[fd00:ec2::254]", "http://[::ffff:169.254.169.254]",
    ]) expect(blocked(u), u).toBe(true);
  });

  it("refuses other schemes and addresses with a user name or password in them", () => {
    for (const u of ["file:///etc/passwd", "ftp://example.com", "gopher://example.com", "https://user:pass@gitlab.example.com", "not a url"]) {
      expect(blocked(u), u).toBe(true);
    }
  });
});
