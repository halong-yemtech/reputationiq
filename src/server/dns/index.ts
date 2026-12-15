import "server-only";
import { Resolver } from "node:dns/promises";
import { registerDnsLookup } from "@/lib/email/dns-check";

/**
 * Installs the DNS lookup for sending-identity checks (email.check_dns). It
 * reads public DNS records of the organisation's own sending and reply
 * domains; nothing is sent. Imported by the worker route only.
 */

const EMPTY = new Set(["ENODATA", "ENOTFOUND", "NXDOMAIN", "ENONAME"]);

function resolver(): Resolver {
  return new Resolver({ timeout: 3_000, tries: 2 });
}

async function orEmpty<T>(lookup: () => Promise<T[]>): Promise<T[]> {
  try {
    return await lookup();
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error ? String((error as { code: unknown }).code) : "";
    if (EMPTY.has(code)) return [];
    throw error;
  }
}

registerDnsLookup({
  txt: (name) => orEmpty(async () => (await resolver().resolveTxt(name)).map((chunks) => chunks.join(""))),
  cname: (name) => orEmpty(() => resolver().resolveCname(name)),
  mx: (name) => orEmpty(() => resolver().resolveMx(name)),
});

export {};
