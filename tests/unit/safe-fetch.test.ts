import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import {
  checkHeaders,
  checkUrl,
  isBlockedAddress,
  resolvePublicAddress,
  safeFetchJson,
  SafeFetchError,
  type Resolver,
  type Transport,
  type TransportRequest,
} from "@/server/http/safe-fetch";

const HOSTS = ["api.acme-data.com.au"];
const publicDns: Resolver = async () => [{ address: "93.184.216.34", family: 4 }];

function reply(status: number, body: string, headers: Record<string, string> = { "content-type": "application/json" }) {
  return { status, headers, body: Readable.from([Buffer.from(body)]) };
}

async function failure(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof SafeFetchError) return error.kind;
    throw error;
  }
  return "succeeded";
}

describe("address classification", () => {
  it("blocks private, loopback, link-local, metadata, CGNAT, multicast and reserved IPv4", () => {
    for (const ip of [
      "0.0.0.0",
      "10.1.2.3",
      "100.64.0.1",
      "127.0.0.1",
      "169.254.169.254",
      "172.16.0.1",
      "172.31.255.255",
      "192.168.1.1",
      "198.18.0.1",
      "224.0.0.1",
      "255.255.255.255",
    ]) {
      expect(isBlockedAddress(ip), ip).toBe(true);
    }
    for (const ip of ["93.184.216.34", "1.1.1.1", "172.32.0.1", "100.128.0.1"]) expect(isBlockedAddress(ip), ip).toBe(false);
  });

  it("blocks IPv6 loopback, ULA, link-local and IPv4 smuggled through mapped, NAT64 and 6to4 forms", () => {
    for (const ip of [
      "::",
      "::1",
      "fc00::1",
      "fd12:3456::1",
      "fe80::1%eth0",
      "ff02::1",
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "::ffff:a9fe:a9fe",
      "64:ff9b::a9fe:a9fe",
      "2002:7f00:1::",
      "2001:db8::1",
      "2001:0:4136:e378::1",
      "not-an-ip",
    ]) {
      expect(isBlockedAddress(ip), ip).toBe(true);
    }
    for (const ip of ["2606:4700:4700::1111", "::ffff:93.184.216.34", "2a00:1450:4001::200e"]) {
      expect(isBlockedAddress(ip), ip).toBe(false);
    }
  });
});

describe("URL and header checks", () => {
  it("allows only https on 443 to an exact approved hostname", () => {
    expect(checkUrl("https://api.acme-data.com.au/v1/search?q=a", HOSTS).hostname).toBe("api.acme-data.com.au");
    expect(checkUrl("https://API.ACME-DATA.com.au:443/v1", HOSTS).pathname).toBe("/v1");
    for (const bad of [
      "http://api.acme-data.com.au/v1",
      "https://api.acme-data.com.au:8443/v1",
      "https://user:pass@api.acme-data.com.au/v1",
      "https://evil.com/v1",
      "https://api.acme-data.com.au.evil.com/v1",
      "https://169.254.169.254/latest",
      "https://[::1]/",
      "file:///etc/passwd",
      "not a url",
    ]) {
      expect(() => checkUrl(bad, HOSTS), bad).toThrow(SafeFetchError);
    }
  });

  it("refuses host, hop-by-hop, cookie and forwarding headers and header injection", () => {
    expect(checkHeaders({ "X-Api-Key": "secret-value" })).toEqual({ "X-Api-Key": "secret-value" });
    for (const name of ["Host", "cookie", "Transfer-Encoding", "X-Forwarded-For", "bad header"]) {
      expect(() => checkHeaders({ [name]: "x" }), name).toThrow(SafeFetchError);
    }
    expect(() => checkHeaders({ "X-Api-Key": "a\r\nHost: evil" })).toThrow(SafeFetchError);
  });
});

describe("DNS pinning", () => {
  it("refuses a host if any answer is private (rebinding) and returns the checked address", async () => {
    expect(await resolvePublicAddress("api.acme-data.com.au", publicDns)).toEqual({ address: "93.184.216.34", family: 4 });
    const mixed: Resolver = async () => [
      { address: "93.184.216.34", family: 4 },
      { address: "10.0.0.5", family: 4 },
    ];
    expect(await failure(resolvePublicAddress("api.acme-data.com.au", mixed))).toBe("address_blocked");
    expect(await failure(resolvePublicAddress("x", async () => []))).toBe("network");
    expect(
      await failure(
        resolvePublicAddress("x", async () => {
          throw new Error("ENOTFOUND");
        }),
      ),
    ).toBe("network");
  });

  it("connects to the address it checked", async () => {
    const seen: TransportRequest[] = [];
    const transport: Transport = async (req) => {
      seen.push(req);
      return reply(200, '{"ok":true}');
    };
    const result = await safeFetchJson("https://api.acme-data.com.au/v1", {
      allowedHosts: HOSTS,
      timeoutMs: 1000,
      resolver: publicDns,
      transport,
    });
    expect(result.body).toEqual({ ok: true });
    expect(seen[0]!.address.address).toBe("93.184.216.34");
  });
});

describe("responses and redirects", () => {
  const run = (transport: Transport, extra: Partial<Parameters<typeof safeFetchJson>[1]> = {}) =>
    safeFetchJson("https://api.acme-data.com.au/v1/search", {
      allowedHosts: HOSTS,
      timeoutMs: 1000,
      resolver: publicDns,
      transport,
      ...extra,
    });

  it("follows same-host redirects only, at most three", async () => {
    let calls = 0;
    const toPath: Transport = async () => {
      calls += 1;
      return calls === 1 ? reply(302, "", { location: "/v2/search" }) : reply(200, "[]");
    };
    expect((await run(toPath)).body).toEqual([]);
    const offHost: Transport = async () => reply(302, "", { location: "https://metadata.internal/latest" });
    expect(await failure(run(offHost))).toBe("host_not_allowed");
    const approvedButDifferent: Transport = async () => reply(301, "", { location: "https://other.acme.com/" });
    expect(
      await failure(run(approvedButDifferent, { allowedHosts: [...HOSTS, "other.acme.com"] })),
    ).toBe("redirect_blocked");
    const toHttp: Transport = async () => reply(302, "", { location: "http://api.acme-data.com.au/v1" });
    expect(await failure(run(toHttp))).toBe("invalid_url");
    const loop: Transport = async () => reply(302, "", { location: "/again" });
    expect(await failure(run(loop))).toBe("redirect_blocked");
  });

  it("caps response size, requires JSON and maps timeouts", async () => {
    const big: Transport = async () => reply(200, JSON.stringify({ data: "x".repeat(2048) }));
    expect(await failure(run(big, { maxBytes: 1024 }))).toBe("too_large");
    const declared: Transport = async () => reply(200, "{}", { "content-type": "application/json", "content-length": "99999999" });
    expect(await failure(run(declared))).toBe("too_large");
    const html: Transport = async () => reply(200, "<html></html>", { "content-type": "text/html" });
    expect(await failure(run(html))).toBe("not_json");
    const broken: Transport = async () => reply(200, "{nope");
    expect(await failure(run(broken))).toBe("not_json");
    const problem: Transport = async () => reply(422, '{"error":"bad"}', { "content-type": "application/problem+json" });
    expect((await run(problem)).status).toBe(422);
    const hang: Transport = (req) =>
      new Promise((_, reject) => req.signal.addEventListener("abort", () => reject(new Error("aborted"))));
    expect(await failure(run(hang, { timeoutMs: 20 }))).toBe("timeout");
    const down: Transport = async () => {
      throw new Error("ECONNREFUSED");
    };
    expect(await failure(run(down))).toBe("network");
  });

  it("sends JSON bodies for POST with a fixed content type", async () => {
    let sent: TransportRequest | undefined;
    const transport: Transport = async (req) => {
      sent = req;
      return reply(200, "{}");
    };
    await run(transport, { method: "POST", body: { q: "plumbers" }, headers: { Authorization: "Bearer t" } });
    expect(sent?.body).toBe('{"q":"plumbers"}');
    expect(sent?.headers).toEqual({ Authorization: "Bearer t", "content-type": "application/json" });
  });
});

describe("provider code makes no direct network calls", () => {
  const roots = ["src/lib/providers", "src/lib/jobs", "src/server/providers"];
  const DIRECT = /\bfetch\s*\(|from\s+["'](node:)?https?["']|require\(["'](node:)?https?["']\)|\baxios\b|\bundici\b|XMLHttpRequest|new\s+WebSocket/;

  function files(dir: string): string[] {
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return [];
    }
    return entries.flatMap((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? files(path) : /\.(ts|tsx)$/.test(name) ? [path] : [];
    });
  }

  it("routes every outbound provider request through src/server/http/safe-fetch.ts", () => {
    const offenders = roots.flatMap(files).filter((path) => DIRECT.test(readFileSync(path, "utf8")));
    expect(offenders).toEqual([]);
  });
});
