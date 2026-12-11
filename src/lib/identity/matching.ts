/**
 * Canonical identity: normalisers and duplicate scoring.
 *
 * The database (private.normalise_*, private.business_match_rule,
 * private.business_match_score in 20261211000700_business_identity.sql) makes
 * every matching decision. This mirror exists for the UI (explaining a
 * candidate pair) and the mock provider; tests/db/parity.test.ts runs the same
 * inputs through both and fails on any difference. Arithmetic is integer
 * (1/10000 units) so rounding matches Postgres numeric exactly.
 */

const NAME_STOPWORDS = new Set([
  "the", "and", "pty", "ltd", "limited", "proprietary", "co", "company", "inc", "incorporated", "of",
]);

/** ASCII-only lower-casing, as Postgres lower() behaves before the non-alphanumeric strip. */
function lowerAscii(value: string): string {
  return value.replace(/[A-Z]/g, (c) => c.toLowerCase());
}

/** Postgres trim(): spaces only. */
function trimSpaces(value: string): string {
  return value.replace(/^ +| +$/g, "");
}

export function normaliseBusinessName(name: string | null | undefined): string {
  const base = trimSpaces(
    lowerAscii(name ?? "")
      .replace(/&/g, " and ")
      .replace(/'/g, "")
      .replace(/’/g, "")
      .replace(/[^a-z0-9]+/g, " "),
  );
  const kept = base.split(" ").filter((t) => t !== "" && !NAME_STOPWORDS.has(t));
  return kept.length > 0 ? kept.join(" ") : base;
}

/** Australian numbers to E.164 (+61...), or null. */
export function normalisePhoneAu(phone: string | null | undefined): string | null {
  const raw = phone ?? "";
  let d = raw.replace(/[^0-9]/g, "");
  if (/^\s*\+/.test(raw) && !d.startsWith("61")) return null;
  if (d.startsWith("0061")) d = d.slice(2);
  if (/^610[2-478]\d{8}$/.test(d)) return `+61${d.slice(3)}`;
  if (/^61[2-478]\d{8}$/.test(d) || /^611[38]00\d{6}$/.test(d) || /^6113\d{4}$/.test(d)) return `+${d}`;
  if (/^0[2-478]\d{8}$/.test(d)) return `+61${d.slice(1)}`;
  if (/^1[38]00\d{6}$/.test(d) || /^13\d{4}$/.test(d)) return `+61${d}`;
  return null;
}

/** Shared hosting, social and email-provider domains identify nobody. */
export const GENERIC_DOMAINS = [
  "gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "yahoo.com", "yahoo.com.au",
  "icloud.com", "bigpond.com", "bigpond.net.au", "optusnet.com.au", "facebook.com", "fb.com",
  "instagram.com", "linkedin.com", "twitter.com", "x.com", "youtube.com", "tiktok.com", "google.com",
  "business.site", "wixsite.com", "squarespace.com", "linktr.ee", "yelp.com", "yelp.com.au",
  "truelocal.com.au", "yellowpages.com.au", "hipages.com.au", "oneflare.com.au",
] as const;

const HOSTNAME = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;

export function normaliseDomain(value: string | null | undefined): string | null {
  let v = lowerAscii(trimSpaces(value ?? ""));
  v = v.replace(/^[a-z][a-z0-9+.-]*:\/\//, "");
  v = v.replace(/[/?#][\s\S]*$/, "");
  v = v.replace(/^[\s\S]*@/, "");
  v = v.replace(/:[0-9]*$/, "");
  v = v.replace(/\.$/, "");
  v = v.replace(/^www[0-9]*\./, "");
  if (v.length < 4 || v.length > 253 || !HOSTNAME.test(v)) return null;
  for (const g of GENERIC_DOMAINS) {
    if (v === g || v.endsWith(`.${g}`)) return null;
  }
  return v;
}

export function normaliseStreet(street: string | null | undefined): string | null {
  const v = trimSpaces(lowerAscii(street ?? "").replace(/[ \t\n\r\f\v]+/g, " "));
  return v === "" ? null : v;
}

/** Distinct name tokens with a light plural stem ("repairs" -> "repair"). */
export function nameTokens(normalised: string | null | undefined): Set<string> {
  const out = new Set<string>();
  for (const t of (normalised ?? "").split(" ")) {
    if (t === "") continue;
    out.add(t.length > 3 && t.endsWith("s") && !t.endsWith("ss") ? t.slice(0, -1) : t);
  }
  return out;
}

/** Token Jaccard similarity in thousandths (0..1000). */
export function tokenJaccardMilli(a: string | null | undefined, b: string | null | undefined): number {
  const ta = nameTokens(a);
  const tb = nameTokens(b);
  if (ta.size + tb.size === 0) return 0;
  let intersection = 0;
  for (const t of ta) if (tb.has(t)) intersection += 1;
  const union = new Set([...ta, ...tb]).size;
  return Math.round((intersection * 1000) / union);
}

export function tokenJaccard(a: string | null | undefined, b: string | null | undefined): number {
  return tokenJaccardMilli(a, b) / 1000;
}

export interface MatchSide {
  name: string | null;
  phone: string | null;
  domain: string | null;
  postcode: string | null;
  street?: string | null;
  abn: string | null;
}

export type MatchRule = "abn_name_postcode" | "name_phone" | "name_domain_postcode";

const same = (a: string | null | undefined, b: string | null | undefined) => a != null && b != null && a === b;
const conflictingAbn = (a: MatchSide, b: MatchSide) => a.abn != null && b.abn != null && a.abn !== b.abn;

/** Deterministic identity rules over normalised values. Conflicting ABNs never match. */
export function businessMatchRule(a: MatchSide, b: MatchSide): MatchRule | null {
  if (conflictingAbn(a, b)) return null;
  if (!a.name || a.name !== b.name) return null;
  if (same(a.abn, b.abn) && same(a.postcode, b.postcode)) return "abn_name_postcode";
  if (same(a.phone, b.phone)) return "name_phone";
  if (same(a.domain, b.domain) && same(a.postcode, b.postcode)) return "name_domain_postcode";
  return null;
}

export const MATCH_WEIGHTS = { name: 0.5, phone: 0.2, domain: 0.15, abn: 0.15, postcode: 0.1, street: 0.05 } as const;

/** Weighted similarity in [0, 1] with 3 decimals; 0 when ABNs conflict. */
export function businessMatchScore(a: MatchSide, b: MatchSide): number {
  if (conflictingAbn(a, b)) return 0;
  const nameMilli = a.name && a.name === b.name ? 1000 : tokenJaccardMilli(a.name, b.name);
  const units =
    5 * nameMilli +
    (same(a.phone, b.phone) ? 2000 : 0) +
    (same(a.domain, b.domain) ? 1500 : 0) +
    (same(a.abn, b.abn) ? 1500 : 0) +
    (same(a.postcode, b.postcode) ? 1000 : 0) +
    (same(normaliseStreet(a.street), normaliseStreet(b.street)) ? 500 : 0);
  return Math.round(Math.min(10_000, units) / 10) / 1000;
}

/** Default thresholds (settings identity.auto_match_threshold / identity.review_threshold). */
export const DEFAULT_AUTO_MATCH_THRESHOLD = 0.9;
export const DEFAULT_REVIEW_THRESHOLD = 0.6;

export function isValidAcn(value: string | null | undefined): boolean {
  const d = (value ?? "").replace(/\s/g, "");
  if (!/^\d{9}$/.test(d)) return false;
  let sum = 0;
  for (let i = 0; i < 8; i += 1) sum += Number(d[i]) * (8 - i);
  return (10 - (sum % 10)) % 10 === Number(d[8]);
}
