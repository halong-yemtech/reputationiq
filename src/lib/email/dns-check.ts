/**
 * DNS checks for a sending identity (EMAIL_ENGINE.md §4.7): SPF, DKIM and
 * DMARC on the sending domain, MX on the reply domain (so replies reach the
 * inbound route) and the custom return-path CNAME (so SPF aligns). Pure
 * evaluation over a lookup function; the real resolver is registered by
 * src/server/dns, so this module stays testable offline.
 */
export type DnsCheckKey = "spf" | "dkim" | "dmarc" | "mx" | "return_path";
export type DnsCheckStatus = "pass" | "warn" | "fail";

export interface DnsCheckResult {
  key: DnsCheckKey;
  status: DnsCheckStatus;
  /** The DNS name that was looked up. */
  host: string;
  /** What a passing record looks like. */
  expected: string;
  /** Records found, shortened. */
  found: string[];
  detail: string;
}

export interface DnsExpectations {
  fromDomain: string;
  replyDomain: string;
  spfInclude: string;
  dkimRecords: readonly string[];
  returnPathHost: string;
  inboundMxHost: string;
}

export interface DnsLookup {
  /** TXT strings at the name (chunks joined), following CNAMEs; [] when none. */
  txt(name: string): Promise<string[]>;
  cname(name: string): Promise<string[]>;
  mx(name: string): Promise<{ exchange: string; priority: number }[]>;
}

let registered: DnsLookup | null = null;

export function registerDnsLookup(lookup: DnsLookup): void {
  registered = lookup;
}

export function dnsLookup(): DnsLookup | null {
  return registered;
}

export const DNS_CHECK_LABELS: Record<DnsCheckKey, string> = {
  spf: "SPF",
  dkim: "DKIM",
  dmarc: "DMARC",
  mx: "Reply MX",
  return_path: "Return path",
};

const short = (v: string) => (v.length > 160 ? `${v.slice(0, 157)}...` : v);
const lower = (v: string) => v.trim().toLowerCase().replace(/\.$/, "");

/** A DKIM record name as MailerSend shows it, made absolute on the sending domain. */
export function dkimHost(record: string, fromDomain: string): string {
  const r = lower(record);
  return r === fromDomain || r.endsWith(`.${fromDomain}`) ? r : `${r}.${fromDomain}`;
}

const SECOND_LEVEL = new Set(["com.au", "net.au", "org.au", "edu.au", "gov.au", "asn.au", "id.au", "co.nz", "co.uk", "org.uk"]);

/** The domain and its parents down to the registrable domain, for DMARC's fallback. */
function dmarcCandidates(domain: string): string[] {
  const labels = domain.split(".");
  const min = SECOND_LEVEL.has(labels.slice(-2).join(".")) ? 3 : 2;
  const out: string[] = [];
  for (let i = 0; labels.length - i >= min; i += 1) out.push(labels.slice(i).join("."));
  return out;
}

export function evaluateSpf(records: string[], exp: DnsExpectations): DnsCheckResult {
  const spf = records.filter((r) => /^v=spf1(\s|$)/i.test(r.trim()));
  const base = { key: "spf" as const, host: exp.fromDomain, expected: `v=spf1 include:${exp.spfInclude} ~all`, found: spf.map(short) };
  if (spf.length === 0) return { ...base, status: "fail", detail: "No SPF record. Add a TXT record on the sending domain." };
  if (spf.length > 1) return { ...base, status: "fail", detail: "More than one SPF record. Merge them into one; receivers ignore both otherwise." };
  const record = spf[0]!.toLowerCase();
  if (/\s\+?all(\s|$)/.test(record)) return { ...base, status: "fail", detail: "The record ends in +all, which lets anyone send as this domain." };
  if (!record.split(/\s+/).includes(`include:${exp.spfInclude}`)) {
    return { ...base, status: "fail", detail: `The SPF record does not include ${exp.spfInclude}.` };
  }
  return { ...base, status: "pass", detail: "One SPF record, including the provider." };
}

export function evaluateDmarc(host: string, records: string[]): DnsCheckResult {
  const dmarc = records.filter((r) => /^v=dmarc1\s*;/i.test(r.trim()));
  const base = {
    key: "dmarc" as const,
    host,
    expected: "v=DMARC1; p=quarantine; rua=mailto:dmarc@your-domain",
    found: dmarc.map(short),
  };
  if (dmarc.length === 0) return { ...base, status: "fail", detail: "No DMARC record. Gmail and Yahoo require one from bulk senders." };
  if (dmarc.length > 1) return { ...base, status: "fail", detail: "More than one DMARC record; receivers ignore both." };
  const tags = new Map(
    dmarc[0]!
      .split(";")
      .map((t) => t.trim().split("="))
      .filter((kv) => kv.length === 2)
      .map(([k, v]) => [k!.trim().toLowerCase(), v!.trim().toLowerCase()]),
  );
  const policy = tags.get("p");
  const reports = tags.has("rua") ? "" : " Add rua=mailto:... to receive aggregate reports.";
  if (policy === "quarantine" || policy === "reject") return { ...base, status: "pass", detail: `Policy ${policy}.${reports}` };
  if (policy === "none") {
    return {
      ...base,
      status: "warn",
      detail: `Policy none (monitoring only). Move to quarantine after two to four weeks of clean reports.${reports}`,
    };
  }
  return { ...base, status: "fail", detail: "The DMARC record has no valid p= policy." };
}

export async function runDnsChecks(lookup: DnsLookup, exp: DnsExpectations): Promise<DnsCheckResult[]> {
  const from = lower(exp.fromDomain);
  const reply = lower(exp.replyDomain);
  const e = { ...exp, fromDomain: from, replyDomain: reply, spfInclude: lower(exp.spfInclude), inboundMxHost: lower(exp.inboundMxHost) };

  const spf = evaluateSpf(await lookup.txt(from), e);

  let dkim: DnsCheckResult;
  const dkimHosts = e.dkimRecords.map((r) => dkimHost(r, from));
  if (dkimHosts.length === 0) {
    dkim = {
      key: "dkim",
      status: "fail",
      host: `<selector>._domainkey.${from}`,
      expected: "The DKIM CNAME records shown on the provider's domain page",
      found: [],
      detail: "No DKIM records are entered for this identity. Copy their names from MailerSend's domain page.",
    };
  } else {
    const missing: string[] = [];
    const found: string[] = [];
    for (const host of dkimHosts) {
      const key = (await lookup.txt(host)).find((t) => /(^|;)\s*p=[a-z0-9+/=]{20,}/i.test(t));
      if (key) found.push(`${host}: key found`);
      else missing.push(host);
    }
    dkim = {
      key: "dkim",
      status: missing.length === 0 ? "pass" : "fail",
      host: dkimHosts.join(", "),
      expected: "A public key (p=...) at every DKIM record",
      found,
      detail: missing.length === 0 ? "Every DKIM record resolves to a public key." : `No DKIM key at ${missing.join(", ")}.`,
    };
  }

  let dmarc: DnsCheckResult | null = null;
  for (const candidate of dmarcCandidates(from)) {
    const records = await lookup.txt(`_dmarc.${candidate}`);
    if (records.some((r) => /^v=dmarc1/i.test(r.trim())) || candidate === dmarcCandidates(from).at(-1)) {
      dmarc = evaluateDmarc(`_dmarc.${candidate}`, records);
      break;
    }
  }

  const mxRecords = await lookup.mx(reply);
  const mxHosts = mxRecords.sort((a, b) => a.priority - b.priority).map((m) => lower(m.exchange));
  const mx: DnsCheckResult = {
    key: "mx",
    host: reply,
    expected: `MX 10 ${e.inboundMxHost}`,
    found: mxRecords.map((m) => `${m.priority} ${lower(m.exchange)}`),
    ...(mxHosts.includes(e.inboundMxHost)
      ? { status: "pass" as const, detail: "Replies reach the provider's inbound route." }
      : mxHosts.length > 0
        ? { status: "warn" as const, detail: `Replies go to ${mxHosts[0]}, not ${e.inboundMxHost}, so the CRM will not see them.` }
        : { status: "fail" as const, detail: "No MX record: replies to this domain bounce." }),
  };

  const rpHost = `${lower(exp.returnPathHost)}.${from}`;
  const cnames = (await lookup.cname(rpHost)).map(lower);
  const returnPath: DnsCheckResult = {
    key: "return_path",
    host: rpHost,
    expected: "CNAME mailersend.net",
    found: cnames,
    ...(cnames.some((c) => c === "mailersend.net" || c.endsWith(".mailersend.net"))
      ? { status: "pass" as const, detail: "Bounces return to the provider under your domain, so SPF aligns." }
      : { status: "warn" as const, detail: "No custom return path. SPF will not align with your domain; DKIM alone carries DMARC." }),
  };

  return [spf, dkim, dmarc!, mx, returnPath];
}

/** What a simulated identity "finds": its reserved domains pass by construction. */
export function simulatedDnsChecks(exp: DnsExpectations): DnsCheckResult[] {
  const from = lower(exp.fromDomain);
  const note = "Simulated: reserved example domains have no real DNS.";
  return [
    { key: "spf", status: "pass", host: from, expected: `v=spf1 include:${exp.spfInclude} ~all`, found: [`v=spf1 include:${exp.spfInclude} ~all`], detail: note },
    { key: "dkim", status: "pass", host: `ms1._domainkey.${from}`, expected: "A public key (p=...)", found: ["key found"], detail: note },
    { key: "dmarc", status: "pass", host: `_dmarc.${from}`, expected: "v=DMARC1; p=quarantine", found: ["v=DMARC1; p=quarantine"], detail: note },
    { key: "mx", status: "pass", host: lower(exp.replyDomain), expected: `MX 10 ${exp.inboundMxHost}`, found: [`10 ${exp.inboundMxHost}`], detail: note },
    { key: "return_path", status: "pass", host: `${exp.returnPathHost}.${from}`, expected: "CNAME mailersend.net", found: ["mailersend.net"], detail: note },
  ];
}
