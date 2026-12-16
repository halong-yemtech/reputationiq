import "server-only";
import { lookup as dnsLookup, type LookupAddress } from "node:dns";
import http from "node:http";
import https from "node:https";
import { BlockList, isIP, type LookupFunction } from "node:net";
import type { Readable } from "node:stream";

/**
 * Outbound request guard for provider adapters (docs/PROVIDER_INTERFACE.md §6).
 * Every live adapter must call providers through safeFetchJson; nothing in
 * this module is used while the application runs in simulation.
 *
 *  - https only, port 443, no credentials in the URL, no IP literals;
 *  - the host must exactly match an approved destination;
 *  - DNS is resolved by our own lookup, every answer is checked against
 *    private, loopback, link-local, metadata, CGNAT, multicast and reserved
 *    ranges (including IPv4-mapped and NAT64 forms), and the connection uses
 *    the address that was checked (no DNS rebinding window);
 *  - redirects are followed manually, only to the same host, at most 3;
 *  - responses must be JSON and are capped in size and time.
 *
 * safeFetchPage reads one web page of a business's own site for website email
 * lookups (owner-approved; docs/COMPLIANCE.md §2) with the same address checks:
 * http or https on the standard ports, only the hosts given (the business's
 * domain and its www. form, also across redirects), HTML or plain text only.
 */

export type SafeFetchErrorKind =
  | "invalid_url"
  | "host_not_allowed"
  | "address_blocked"
  | "redirect_blocked"
  | "too_large"
  | "not_json"
  | "timeout"
  | "network";

export class SafeFetchError extends Error {
  constructor(
    readonly kind: SafeFetchErrorKind,
    message: string,
  ) {
    super(message);
    this.name = "SafeFetchError";
  }
}

// ---------------------------------------------------------------- addresses

const BLOCKED = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8], // "this" network
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // carrier-grade NAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, including cloud metadata 169.254.169.254
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.88.99.0", 24], // 6to4 relay anycast
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 4], // multicast
  ["240.0.0.0", 4], // reserved, including broadcast
] as const) {
  BLOCKED.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
  ["::", 128], // unspecified
  ["::1", 128], // loopback
  ["::", 96], // IPv4-compatible (deprecated)
  ["100::", 64], // discard-only
  ["2001:db8::", 32], // documentation
  ["fc00::", 7], // unique local
  ["fe80::", 10], // link-local
  ["fec0::", 10], // site-local (deprecated)
  ["ff00::", 8], // multicast
] as const) {
  BLOCKED.addSubnet(network, prefix, "ipv6");
}

/** Expands an IPv6 address (optionally with a dotted IPv4 tail) to 16 bytes. */
function ipv6Bytes(address: string): number[] | null {
  let text = address.toLowerCase().split("%")[0]!;
  const v4 = /(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  let tail: number[] = [];
  if (v4) {
    tail = v4.slice(1).map(Number);
    if (tail.some((n) => n > 255)) return null;
    text = text.slice(0, v4.index) + "0:0";
  }
  const halves = text.split("::");
  if (halves.length > 2) return null;
  const parse = (part: string) => (part ? part.split(":").map((h) => (/^[0-9a-f]{1,4}$/.test(h) ? parseInt(h, 16) : NaN)) : []);
  const head = parse(halves[0]!);
  const rest = halves.length === 2 ? parse(halves[1]!) : [];
  const fill = 8 - head.length - rest.length;
  if (fill < 0 || (halves.length === 1 && fill !== 0) || [...head, ...rest].some(Number.isNaN)) return null;
  const words = [...head, ...Array<number>(halves.length === 2 ? fill : 0).fill(0), ...rest];
  const bytes = words.flatMap((w) => [w >> 8, w & 0xff]);
  if (tail.length) bytes.splice(12, 4, ...tail);
  return bytes;
}

/** True for any address a provider request must never reach. Unknown formats are blocked (fail closed). */
export function isBlockedAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return BLOCKED.check(address, "ipv4");
  if (family !== 6) return true;
  const bytes = ipv6Bytes(address);
  if (!bytes) return true;
  const embedded = (offset: number) => bytes.slice(offset, offset + 4).join(".");
  const zero = (from: number, to: number) => bytes.slice(from, to).every((b) => b === 0);
  // IPv4-mapped ::ffff:a.b.c.d
  if (zero(0, 10) && bytes[10] === 0xff && bytes[11] === 0xff) return isBlockedAddress(embedded(12));
  // NAT64 64:ff9b::/96
  if (bytes[0] === 0x00 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b && zero(4, 12)) {
    return isBlockedAddress(embedded(12));
  }
  // 6to4 2002:a.b.c.d::/48
  if (bytes[0] === 0x20 && bytes[1] === 0x02) return isBlockedAddress(embedded(2));
  // Teredo 2001:0::/32 carries an obfuscated client address: refuse outright.
  if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x00 && bytes[3] === 0x00) return true;
  return BLOCKED.check(address.split("%")[0]!, "ipv6");
}

// ---------------------------------------------------------------- URLs

/** Validates a request URL against the approved hosts; returns the parsed URL. */
export function checkUrl(raw: string, allowedHosts: readonly string[]): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new SafeFetchError("invalid_url", "The provider URL is not valid.");
  }
  if (url.protocol !== "https:") throw new SafeFetchError("invalid_url", "Provider requests must use https.");
  if (url.port !== "" && url.port !== "443") throw new SafeFetchError("invalid_url", "Provider requests must use port 443.");
  if (url.username || url.password) throw new SafeFetchError("invalid_url", "Credentials must not appear in the URL.");
  const host = url.hostname;
  if (isIP(host.replace(/^\[|\]$/g, "")) !== 0) {
    throw new SafeFetchError("invalid_url", "Provider URLs must use a hostname, not an IP address.");
  }
  if (!allowedHosts.includes(host)) {
    throw new SafeFetchError("host_not_allowed", `${host} is not an approved destination.`);
  }
  return url;
}

// ---------------------------------------------------------------- DNS

export type Resolver = (hostname: string) => Promise<LookupAddress[]>;

const systemResolver: Resolver = (hostname) =>
  new Promise((resolve, reject) => {
    dnsLookup(hostname, { all: true, verbatim: true }, (error, addresses) => (error ? reject(error) : resolve(addresses)));
  });

/**
 * Resolves a host and checks every answer. If any answer is blocked the
 * request is refused (a mixed answer is a rebinding signal), so the address
 * the socket connects to is always one that was checked.
 */
export async function resolvePublicAddress(hostname: string, resolver: Resolver = systemResolver): Promise<LookupAddress> {
  let answers: LookupAddress[];
  try {
    answers = await resolver(hostname);
  } catch {
    throw new SafeFetchError("network", `Could not resolve ${hostname}.`);
  }
  if (answers.length === 0) throw new SafeFetchError("network", `Could not resolve ${hostname}.`);
  const blocked = answers.find((a) => isBlockedAddress(a.address));
  if (blocked) throw new SafeFetchError("address_blocked", `${hostname} resolves to a private or reserved address.`);
  return answers[0]!;
}

// ---------------------------------------------------------------- requests

/** Headers adapters may set. Host, cookies, hop-by-hop and proxy headers are never accepted. */
const HEADER_NAME = /^[A-Za-z0-9-]{1,64}$/;
const FORBIDDEN_HEADERS = new Set([
  "host",
  "connection",
  "content-length",
  "transfer-encoding",
  "upgrade",
  "te",
  "trailer",
  "keep-alive",
  "proxy-authorization",
  "proxy-connection",
  "cookie",
  "forwarded",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-real-ip",
]);

export function checkHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    if (!HEADER_NAME.test(name) || FORBIDDEN_HEADERS.has(name.toLowerCase())) {
      throw new SafeFetchError("invalid_url", `The header "${name}" cannot be set on provider requests.`);
    }
    if (/[\r\n\0]/.test(value) || value.length > 4096) {
      throw new SafeFetchError("invalid_url", `The value of "${name}" is not allowed.`);
    }
    out[name] = value;
  }
  return out;
}

export interface TransportRequest {
  url: URL;
  address: LookupAddress;
  method: "GET" | "POST";
  headers: Record<string, string>;
  body: string | null;
  signal: AbortSignal;
}

export interface TransportResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: AsyncIterable<Uint8Array> & Partial<Pick<Readable, "destroy">>;
}

export type Transport = (request: TransportRequest) => Promise<TransportResponse>;

/**
 * A socket lookup that always answers with the checked address, so the
 * connection goes where resolvePublicAddress said it would (no second DNS
 * answer). Node 20+ connects with autoSelectFamily and asks for every address
 * (`all: true`), expecting an array; answering with a single address there
 * fails every request with "Invalid IP address: undefined".
 */
export function pinnedLookup(address: LookupAddress): LookupFunction {
  return (_hostname, options, callback) => {
    if (options?.all) callback(null, [{ address: address.address, family: address.family }]);
    else callback(null, address.address, address.family);
  };
}

/** Node https with the checked address pinned through the socket's lookup. TLS still verifies the hostname. */
const httpsTransport: Transport = (req) =>
  new Promise((resolve, reject) => {
    const request = https.request(
      req.url,
      {
        method: req.method,
        headers: { ...req.headers, accept: "application/json" },
        signal: req.signal,
        servername: req.url.hostname,
        lookup: pinnedLookup(req.address),
      },
      (response) => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: response }),
    );
    request.on("error", reject);
    if (req.body !== null) request.write(req.body);
    request.end();
  });

export interface SafeFetchOptions {
  allowedHosts: readonly string[];
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  /** JSON request body (POST only). */
  body?: unknown;
  timeoutMs: number;
  maxBytes?: number;
  signal?: AbortSignal;
  /** Test seams; production uses DNS and https. */
  resolver?: Resolver;
  transport?: Transport;
}

export interface SafeFetchResult {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: unknown;
  latencyMs: number;
}

const MAX_REDIRECTS = 3;
export const DEFAULT_MAX_BYTES = 5 * 1024 * 1024;

async function readCapped(response: TransportResponse, maxBytes: number): Promise<string> {
  const declared = Number(response.headers["content-length"]);
  if (Number.isFinite(declared) && declared > maxBytes) {
    response.body.destroy?.();
    throw new SafeFetchError("too_large", "The provider response is larger than allowed.");
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > maxBytes) {
      response.body.destroy?.();
      throw new SafeFetchError("too_large", "The provider response is larger than allowed.");
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function isJson(contentType: string | string[] | undefined): boolean {
  const value = Array.isArray(contentType) ? contentType[0] : contentType;
  return /^application\/([a-z0-9.+-]*\+)?json(\s*;|$)/i.test(value?.trim() ?? "");
}

/** Makes one guarded JSON request (following at most 3 same-host redirects). */
export async function safeFetchJson(rawUrl: string, options: SafeFetchOptions): Promise<SafeFetchResult> {
  const started = performance.now();
  const timeout = AbortSignal.timeout(options.timeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const method = options.method ?? "GET";
  const headers = checkHeaders(options.headers ?? {});
  const body = method === "POST" && options.body !== undefined ? JSON.stringify(options.body) : null;
  if (body !== null) headers["content-type"] = "application/json";
  const transport = options.transport ?? httpsTransport;
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;

  let url = checkUrl(rawUrl, options.allowedHosts);
  const originalHost = url.hostname;
  try {
    for (let hop = 0; ; hop += 1) {
      const address = await resolvePublicAddress(url.hostname, options.resolver);
      if (signal.aborted) throw new SafeFetchError("timeout", "The provider did not answer in time.");
      const response = await transport({ url, address, method, headers, body, signal });
      if (response.status >= 300 && response.status < 400 && response.headers.location) {
        response.body.destroy?.();
        if (hop >= MAX_REDIRECTS) throw new SafeFetchError("redirect_blocked", "The provider redirected too many times.");
        const location = Array.isArray(response.headers.location) ? response.headers.location[0]! : response.headers.location;
        const next = checkUrl(new URL(location, url).toString(), options.allowedHosts);
        if (next.hostname !== originalHost) {
          throw new SafeFetchError("redirect_blocked", "The provider redirected to a different host.");
        }
        url = next;
        continue;
      }
      const text = await readCapped(response, maxBytes);
      const latencyMs = Math.round(performance.now() - started);
      if (text.length > 0 && !isJson(response.headers["content-type"])) {
        throw new SafeFetchError("not_json", "The provider did not return JSON.");
      }
      let parsed: unknown = null;
      if (text.length > 0) {
        try {
          parsed = JSON.parse(text);
        } catch {
          throw new SafeFetchError("not_json", "The provider returned malformed JSON.");
        }
      }
      return { status: response.status, headers: response.headers, body: parsed, latencyMs };
    }
  } catch (error) {
    if (error instanceof SafeFetchError) throw error;
    if (signal.aborted) throw new SafeFetchError("timeout", "The provider did not answer in time.");
    throw new SafeFetchError("network", "The provider could not be reached.");
  }
}

// ---------------------------------------------------------------- web pages

/** Validates a page URL: http(s) on the standard port, a hostname (not an IP) from the allowed hosts. */
export function checkPageUrl(raw: string, allowedHosts: readonly string[]): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new SafeFetchError("invalid_url", "The page URL is not valid.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new SafeFetchError("invalid_url", "Pages are read over http or https only.");
  }
  if (url.port !== "" && url.port !== (url.protocol === "https:" ? "443" : "80")) {
    throw new SafeFetchError("invalid_url", "Pages are read on the standard ports only.");
  }
  if (url.username || url.password) throw new SafeFetchError("invalid_url", "Credentials must not appear in the URL.");
  if (isIP(url.hostname.replace(/^\[|\]$/g, "")) !== 0) {
    throw new SafeFetchError("invalid_url", "Pages must be addressed by hostname, not an IP address.");
  }
  if (!allowedHosts.includes(url.hostname.toLowerCase())) {
    throw new SafeFetchError("host_not_allowed", `${url.hostname} is not the business's own site.`);
  }
  return url;
}

/** Node http/https with the checked address pinned through the socket's lookup. */
const pageTransport: Transport = (req) =>
  new Promise((resolve, reject) => {
    const options = {
      method: req.method,
      headers: req.headers,
      signal: req.signal,
      lookup: pinnedLookup(req.address),
    };
    const onResponse = (response: http.IncomingMessage) =>
      resolve({ status: response.statusCode ?? 0, headers: response.headers, body: response });
    const request =
      req.url.protocol === "https:"
        ? https.request(req.url, { ...options, servername: req.url.hostname }, onResponse)
        : http.request(req.url, options, onResponse);
    request.on("error", reject);
    request.end();
  });

export interface SafePageOptions {
  allowedHosts: readonly string[];
  userAgent: string;
  timeoutMs: number;
  maxBytes?: number;
  signal?: AbortSignal;
  /** Test seams; production uses DNS and http(s). */
  resolver?: Resolver;
  transport?: Transport;
}

export interface SafePageResult {
  status: number;
  /** The URL that answered, after redirects. */
  url: string;
  contentType: string | null;
  /** The body for HTML and plain text; empty for anything else (not downloaded). */
  text: string;
  latencyMs: number;
}

const MAX_PAGE_REDIRECTS = 5;
export const DEFAULT_PAGE_MAX_BYTES = 1_500_000;

/** Reads one page of an allowed site (following at most 5 redirects within the allowed hosts). */
export async function safeFetchPage(rawUrl: string, options: SafePageOptions): Promise<SafePageResult> {
  const started = performance.now();
  const timeout = AbortSignal.timeout(options.timeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const transport = options.transport ?? pageTransport;
  const maxBytes = options.maxBytes ?? DEFAULT_PAGE_MAX_BYTES;
  const headers = checkHeaders({
    "user-agent": options.userAgent,
    accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.1",
    "accept-language": "en-AU,en;q=0.9",
  });

  let url = checkPageUrl(rawUrl, options.allowedHosts);
  try {
    for (let hop = 0; ; hop += 1) {
      const address = await resolvePublicAddress(url.hostname, options.resolver);
      if (signal.aborted) throw new SafeFetchError("timeout", "The site did not answer in time.");
      const response = await transport({ url, address, method: "GET", headers, body: null, signal });
      if (response.status >= 300 && response.status < 400 && response.headers.location) {
        response.body.destroy?.();
        if (hop >= MAX_PAGE_REDIRECTS) throw new SafeFetchError("network", "The site redirected too many times.");
        const location = Array.isArray(response.headers.location) ? response.headers.location[0]! : response.headers.location;
        let target: URL;
        try {
          target = new URL(location, url);
        } catch {
          throw new SafeFetchError("network", "The site sent an invalid redirect.");
        }
        if (!options.allowedHosts.includes(target.hostname.toLowerCase())) {
          throw new SafeFetchError("redirect_blocked", `The site redirects to ${target.hostname}, which is not the business's own domain.`);
        }
        url = checkPageUrl(target.toString(), options.allowedHosts);
        continue;
      }
      const rawType = response.headers["content-type"];
      const contentType = (Array.isArray(rawType) ? rawType[0] : rawType)?.trim() || null;
      if (!/^(text\/html|application\/xhtml\+xml|text\/plain)(\s*;|$)/i.test(contentType ?? "")) {
        response.body.destroy?.();
        return { status: response.status, url: url.toString(), contentType, text: "", latencyMs: Math.round(performance.now() - started) };
      }
      const text = await readCapped(response, maxBytes);
      return { status: response.status, url: url.toString(), contentType, text, latencyMs: Math.round(performance.now() - started) };
    }
  } catch (error) {
    if (error instanceof SafeFetchError) throw error;
    if (signal.aborted) throw new SafeFetchError("timeout", "The site did not answer in time.");
    throw new SafeFetchError("network", "The site could not be reached.");
  }
}
