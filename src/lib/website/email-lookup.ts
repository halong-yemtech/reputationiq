import { PageFetchError, type PageFetcher, type PageFetchResult } from "./fetcher";

/**
 * Reads a business's own website for the email addresses it publishes
 * (owner decision of 2026-12-15; docs/COMPLIANCE.md §2).
 *
 *  - Only the domain on record and its www. form; a redirect anywhere else
 *    ends the lookup.
 *  - robots.txt is obeyed for the ReputationIQ token (else "*"). A server
 *    error on robots.txt counts as "do not read".
 *  - The home page and at most three same-site contact or about pages.
 *  - Addresses are taken only as the site shows them: mailto links, visible
 *    text and schema.org "email" values. Addresses the site hides (scripts,
 *    Cloudflare email protection, "name [at] domain") are not decoded.
 *  - Kept: addresses on the business's own domain, or on a common personal
 *    mail service small businesses use (Gmail, BigPond...). Addresses on any
 *    other domain (a web developer's credit, a supplier) are skipped, so an
 *    address is never attributed to the wrong business.
 *  - A "no unsolicited email" notice on any page read is reported, which
 *    rules out inferred consent from publication for the addresses found.
 */

export const ROBOTS_TOKEN = "ReputationIQ";
export const MAX_PAGES = 4;
export const MAX_ADDRESSES = 10;
// Small-business sites on shared hosting often take 4 to 6 s, mostly a redirect
// to www. first. With 4 s and 6 s, 37 of the first 98 hosted lookups ended
// "did not answer in time".
const PAGE_TIMEOUT_MS = 10_000;
const ROBOTS_TIMEOUT_MS = 8_000;
/** Do not start another page with less than this left. */
const MIN_REMAINING_MS = PAGE_TIMEOUT_MS + 1_000;

export type LookupOutcome = "found" | "none_found" | "robots_blocked" | "unreachable" | "redirected_elsewhere" | "not_own_site";

export interface FoundAddress {
  email: string;
  url: string;
}

export interface LookupResult {
  outcome: LookupOutcome;
  pages: number;
  items: FoundAddress[];
  noMarketingNotice: boolean;
  detail: string | null;
}

/** Social, directory and site-builder hosts: a domain on record there is not the business's own site. */
const PLATFORM_DOMAINS = [
  "facebook.com",
  "fb.com",
  "instagram.com",
  "linkedin.com",
  "twitter.com",
  "x.com",
  "youtube.com",
  "tiktok.com",
  "google.com",
  "goo.gl",
  "g.page",
  "business.site",
  "sites.google.com",
  "linktr.ee",
  "yelp.com",
  "yelp.com.au",
  "truelocal.com.au",
  "yellowpages.com.au",
  "hotfrog.com.au",
  "localsearch.com.au",
  "oneflare.com.au",
  "hipages.com.au",
  "airtasker.com",
  "gumtree.com.au",
  "seek.com.au",
  "wixsite.com",
  "square.site",
  "squarespace.com",
  "weebly.com",
  "wordpress.com",
  "blogspot.com",
  "godaddysites.com",
];

/** Addresses that are placeholders or belong to web platforms, not the business. */
const IGNORED_EMAIL_DOMAINS = [
  /^example\.(com|net|org)$/,
  /(^|\.)(example|test|invalid|localhost)$/,
  /^(your)?(domain|site|website|email|company|business)\.(com|com\.au|net)$/,
  /(^|\.)sentry\.io$/,
  /(^|\.)sentry-next\.wixpress\.com$/,
  /(^|\.)wixpress\.com$/,
  /(^|\.)wix\.com$/,
  /(^|\.)godaddy\.com$/,
  /(^|\.)squarespace\.com$/,
];

/** Personal mail services small Australian businesses commonly publish. */
const PERSONAL_MAIL_DOMAINS = new Set([
  "gmail.com", "googlemail.com", "outlook.com", "outlook.com.au", "hotmail.com", "hotmail.com.au", "live.com", "live.com.au",
  "msn.com", "yahoo.com", "yahoo.com.au", "icloud.com", "me.com", "mac.com", "aol.com", "protonmail.com", "proton.me", "zoho.com",
  "bigpond.com", "bigpond.com.au", "bigpond.net.au", "optusnet.com.au", "iinet.net.au", "westnet.com.au", "tpg.com.au",
  "internode.on.net", "aapt.net.au", "dodo.com.au", "adam.com.au", "ozemail.com.au",
]);

const ASSET_TLDS = new Set([
  "png", "jpg", "jpeg", "gif", "svg", "webp", "avif", "ico", "bmp", "tif", "tiff",
  "css", "js", "mjs", "map", "json", "woff", "woff2", "ttf", "eot", "otf", "mp4", "webm", "mp3", "pdf",
]);

const EMAIL_SHAPE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const EMAIL_IN_TEXT = /[a-z0-9][a-z0-9._%+-]{0,63}@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+/gi;

const NO_MARKETING_NOTICE = [
  /\bunsolicited\s+(commercial\s+)?(e-?mails?|electronic\s+messages?|messages?|marketing|solicitations?|sales|offers?|approaches?)\b/i,
  /\b(no|not\s+accept(ing)?|do\s+not\s+send(\s+us)?|don'?t\s+send(\s+us)?)\s+(any\s+)?(spam|marketing\s+(e-?mails?|messages?)|sales\s+(e-?mails?|calls?|pitches?)|solicitations?)\b/i,
  /\bdoes\s+not\s+consent\s+to\s+(receiving\s+)?(commercial|marketing|unsolicited)\b/i,
];

const CONTACT_HINT = /contact|enquir|inquir|get-?in-?touch|reach-?us|talk-?to-?us|about|team|our-?people|staff|location|find-?us/i;
const CONTACT_FIRST = /contact|enquir|inquir|get-?in-?touch|reach-?us|talk-?to-?us/i;
const SKIPPED_PATH = /\.(pdf|jpe?g|png|gif|svg|webp|zip|docx?|xlsx?|pptx?|mp4|mp3)$/i;

// ---------------------------------------------------------------- hosts

/** The business's domain without "www.", or null when it is not a usable own-site host. */
export function siteDomain(raw: string): string | null {
  const host = raw.trim().toLowerCase().replace(/^www\./, "").replace(/\.$/, "");
  if (!/^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host)) return null;
  return host;
}

export function isPlatformDomain(domain: string): boolean {
  return PLATFORM_DOMAINS.some((p) => domain === p || domain.endsWith(`.${p}`));
}

export function allowedHosts(domain: string): string[] {
  return [domain, `www.${domain}`];
}

// ---------------------------------------------------------------- robots.txt

interface RobotsRule {
  allow: boolean;
  path: string;
}

/** Parses robots.txt into the rules for our token (or "*" when there is no group for us). */
export function parseRobots(text: string, token = ROBOTS_TOKEN): RobotsRule[] {
  const ours: RobotsRule[] = [];
  const star: RobotsRule[] = [];
  let agents: string[] = [];
  let inRules = false;
  let matchedOurs = false;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const field = line.slice(0, colon).trim().toLowerCase();
    const value = line.slice(colon + 1).trim();
    if (field === "user-agent") {
      if (inRules) {
        agents = [];
        inRules = false;
      }
      agents.push(value.toLowerCase());
      continue;
    }
    if (field !== "allow" && field !== "disallow") continue;
    inRules = true;
    const rule = { allow: field === "allow", path: value };
    if (agents.some((a) => a !== "*" && token.toLowerCase().startsWith(a))) {
      matchedOurs = true;
      ours.push(rule);
    } else if (agents.includes("*")) {
      star.push(rule);
    }
  }
  return matchedOurs ? ours : star;
}

function ruleMatches(rulePath: string, path: string): boolean {
  if (rulePath === "") return false;
  const anchored = rulePath.endsWith("$");
  const pattern = (anchored ? rulePath.slice(0, -1) : rulePath)
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join(".*");
  return new RegExp(`^${pattern}${anchored ? "$" : ""}`).test(path);
}

/** Longest matching rule wins; on a tie Allow wins; no match allows. */
export function robotsAllows(rules: readonly RobotsRule[], path: string): boolean {
  let best: RobotsRule | null = null;
  for (const rule of rules) {
    if (!ruleMatches(rule.path, path)) continue;
    if (!best || rule.path.length > best.path.length || (rule.path.length === best.path.length && rule.allow)) best = rule;
  }
  return best ? best.allow : true;
}

// ---------------------------------------------------------------- HTML

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", commat: "@", period: "." };

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,8});/gi, (whole, code: string) => {
    if (code[0] === "#") {
      const n = code[1] === "x" || code[1] === "X" ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : whole;
    }
    return ENTITIES[code.toLowerCase()] ?? whole;
  });
}

/** Visible text: scripts, styles and comments removed, tags replaced by spaces. */
export function visibleText(html: string): string {
  return decodeEntities(
    html
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<(script|style|template|svg)\b[\s\S]*?<\/\1\s*>/gi, " ")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/\s+/g, " ")
    .trim();
}

function attr(tag: string, name: string): string | null {
  const m = new RegExp(`\\s${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
  return m ? decodeEntities(m[2] ?? m[3] ?? m[4] ?? "") : null;
}

/** Cleans one candidate; null when it is not a usable address. */
export function cleanEmail(raw: string): string | null {
  let email = raw.trim().toLowerCase().replace(/^mailto:/, "");
  email = email.split("?")[0]!.replace(/[.,;:)\]]+$/, "");
  if (email.length > 254 || !EMAIL_SHAPE.test(email)) return null;
  const domain = email.slice(email.indexOf("@") + 1);
  const tld = domain.slice(domain.lastIndexOf(".") + 1);
  if (ASSET_TLDS.has(tld)) return null;
  if (IGNORED_EMAIL_DOMAINS.some((p) => p.test(domain))) return null;
  return email;
}

/** The addresses a page shows: mailto links, visible text and schema.org JSON-LD "email" values. */
export function extractEmails(html: string): string[] {
  const found = new Set<string>();
  const add = (raw: string) => {
    const email = cleanEmail(raw);
    if (email) found.add(email);
  };
  for (const m of html.matchAll(/<a\b[^>]*>/gi)) {
    const href = attr(m[0], "href");
    if (href && /^\s*mailto:/i.test(href)) {
      let decoded = href.trim().slice(7);
      try {
        decoded = decodeURIComponent(decoded);
      } catch {
        // Keep the raw value; cleanEmail rejects anything malformed.
      }
      for (const part of decoded.split(/[,;]/)) add(part);
    }
  }
  for (const m of html.matchAll(/<script\b[^>]*type\s*=\s*["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script\s*>/gi)) {
    for (const e of m[1]!.matchAll(/"email"\s*:\s*"([^"]{3,260})"/gi)) add(decodeEntities(e[1]!));
  }
  for (const m of visibleText(html).matchAll(EMAIL_IN_TEXT)) add(m[0]);
  return [...found];
}

export function hasNoMarketingNotice(html: string): boolean {
  const text = visibleText(html);
  return NO_MARKETING_NOTICE.some((p) => p.test(text));
}

/** Same-site links that look like contact or about pages, contact pages first. */
export function contactLinks(html: string, pageUrl: string, hosts: readonly string[], limit = MAX_PAGES - 1): string[] {
  const scored: { url: string; score: number }[] = [];
  const seen = new Set<string>();
  for (const m of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi)) {
    const href = attr(`<a ${m[1]}>`, "href");
    if (!href || /^\s*(mailto|tel|javascript|data|sms):/i.test(href) || href.trim().startsWith("#")) continue;
    let url: URL;
    try {
      url = new URL(href.trim(), pageUrl);
    } catch {
      continue;
    }
    if ((url.protocol !== "https:" && url.protocol !== "http:") || !hosts.includes(url.hostname.toLowerCase())) continue;
    if (SKIPPED_PATH.test(url.pathname) || url.pathname === "/" || url.pathname === "") continue;
    const label = `${url.pathname} ${visibleText(m[2]!)}`;
    if (!CONTACT_HINT.test(label)) continue;
    url.hash = "";
    const key = `${url.hostname}${url.pathname}${url.search}`.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    scored.push({ url: url.toString(), score: CONTACT_FIRST.test(label) ? 0 : 1 });
  }
  return scored
    .sort((a, b) => a.score - b.score)
    .slice(0, limit)
    .map((s) => s.url);
}

// ---------------------------------------------------------------- lookup

function isHtml(page: PageFetchResult): boolean {
  return /^(text\/html|application\/xhtml\+xml)/i.test(page.contentType ?? "") && page.text.length > 0;
}

const emailDomain = (email: string) => email.slice(email.indexOf("@") + 1);

/** True for the business's own domain (or a subdomain of it). */
export function isOwnDomain(email: string, domain: string): boolean {
  const d = emailDomain(email);
  return d === domain || d.endsWith(`.${domain}`);
}

/** Whether an address found on the site can be attributed to the business. */
export function belongsToBusiness(email: string, domain: string): boolean {
  return isOwnDomain(email, domain) || PERSONAL_MAIL_DOMAINS.has(emailDomain(email));
}

/** Keeps the business's addresses, its own domain first; capped. */
function rank(items: FoundAddress[], domain: string): { kept: FoundAddress[]; skipped: number } {
  const kept = items.filter((i) => belongsToBusiness(i.email, domain));
  kept.sort((a, b) => Number(isOwnDomain(b.email, domain)) - Number(isOwnDomain(a.email, domain)));
  return { kept: kept.slice(0, MAX_ADDRESSES), skipped: items.length - kept.length };
}

export interface LookupOptions {
  fetchPage: PageFetcher;
  signal: AbortSignal;
  /** Total time the lookup may take. */
  budgetMs: number;
  now?: () => number;
}

/** Looks up the published addresses on a business's own site. Never throws for site problems. */
export async function lookupWebsiteEmails(rawDomain: string, options: LookupOptions): Promise<LookupResult> {
  const now = options.now ?? (() => Date.now());
  const deadline = now() + options.budgetMs;
  const domain = siteDomain(rawDomain);
  if (!domain) return { outcome: "not_own_site", pages: 0, items: [], noMarketingNotice: false, detail: "The website on record is not a valid domain." };
  if (isPlatformDomain(domain)) {
    return { outcome: "not_own_site", pages: 0, items: [], noMarketingNotice: false, detail: `${domain} is a social, directory or site-builder page, not the business's own site.` };
  }
  const hosts = allowedHosts(domain);
  const fetchOnce = (url: string, timeoutMs: number) =>
    options.fetchPage(url, { allowedHosts: hosts, timeoutMs: Math.min(timeoutMs, Math.max(1_000, deadline - now())), signal: options.signal });
  const failure = (error: unknown): LookupResult => {
    if (error instanceof PageFetchError && error.kind === "redirected_elsewhere") {
      return { outcome: "redirected_elsewhere", pages: 0, items: [], noMarketingNotice: false, detail: error.message.slice(0, 300) };
    }
    const message = error instanceof Error ? error.message : "The website could not be reached.";
    return { outcome: "unreachable", pages: 0, items: [], noMarketingNotice: false, detail: message.slice(0, 300) };
  };

  // robots.txt decides the scheme too: https first, then http.
  let origin: string | null = null;
  let rules: RobotsRule[] = [];
  let lastError: unknown = null;
  for (const scheme of ["https", "http"] as const) {
    try {
      const robots = await fetchOnce(`${scheme}://${domain}/robots.txt`, ROBOTS_TIMEOUT_MS);
      const answered = new URL(robots.url);
      origin = `${answered.protocol}//${answered.host}`;
      if (robots.status >= 500) {
        return { outcome: "robots_blocked", pages: 0, items: [], noMarketingNotice: false, detail: `robots.txt answered ${robots.status}; the site is not read.` };
      }
      if (robots.status >= 200 && robots.status < 300) rules = parseRobots(robots.text);
      break;
    } catch (error) {
      if (error instanceof PageFetchError && error.kind === "redirected_elsewhere") return failure(error);
      lastError = error;
    }
  }
  if (!origin) return failure(lastError);
  if (!robotsAllows(rules, "/")) {
    return { outcome: "robots_blocked", pages: 0, items: [], noMarketingNotice: false, detail: "robots.txt does not allow reading the site." };
  }

  const items: FoundAddress[] = [];
  const known = new Set<string>();
  let pages = 0;
  let notice = false;
  const queue: string[] = [`${origin}/`];
  const visited = new Set<string>();
  while (queue.length > 0 && pages < MAX_PAGES) {
    if (options.signal.aborted || deadline - now() < MIN_REMAINING_MS) break;
    const next = queue.shift()!;
    const target = new URL(next);
    if (visited.has(next) || !robotsAllows(rules, `${target.pathname || "/"}${target.search}`)) continue;
    visited.add(next);
    let page: PageFetchResult;
    try {
      page = await fetchOnce(next, PAGE_TIMEOUT_MS);
    } catch (error) {
      if (pages === 0) return failure(error);
      continue;
    }
    pages += 1;
    if (page.status >= 400 || !isHtml(page)) {
      if (pages === 1 && page.status >= 400) {
        return { outcome: "unreachable", pages, items: [], noMarketingNotice: false, detail: `The home page answered ${page.status}.` };
      }
      continue;
    }
    if (hasNoMarketingNotice(page.text)) notice = true;
    for (const email of extractEmails(page.text)) {
      if (known.has(email)) continue;
      known.add(email);
      items.push({ email, url: page.url.slice(0, 500) });
    }
    if (pages === 1) {
      for (const link of contactLinks(page.text, page.url, hosts)) if (!visited.has(link)) queue.push(link);
    }
  }
  const { kept, skipped } = rank(items, domain);
  const notes = [
    notice ? "A page says the business does not want unsolicited commercial email." : null,
    skipped > 0 ? `Skipped ${skipped} ${skipped === 1 ? "address" : "addresses"} on other domains (not attributable to the business).` : null,
  ].filter(Boolean);
  return {
    outcome: kept.length > 0 ? "found" : "none_found",
    pages,
    items: kept,
    noMarketingNotice: notice,
    detail: notes.length > 0 ? notes.join(" ").slice(0, 300) : null,
  };
}

/** A deterministic stand-in for test businesses: a reserved .example address, no request made. */
export function simulatedLookup(rawDomain: string): LookupResult {
  const domain = siteDomain(rawDomain) ?? "business.example";
  const host = /(^|\.)(example|test|invalid)$/.test(domain) ? domain : `${domain.replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "")}.example`;
  return {
    outcome: "found",
    pages: 2,
    items: [{ email: `info@${host}`, url: `https://${host}/contact` }],
    noMarketingNotice: false,
    detail: "Simulated for a test business; no request was made.",
  };
}
