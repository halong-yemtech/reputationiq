/**
 * Outreach programme vocabulary for the UI (docs/OUTREACH_PROGRAMME.md).
 * The database (20261217000100_outreach_programme.sql) decides who is skipped;
 * these are the words staff see.
 */
export const SKIP_REASONS = [
  "no_email",
  "suppressed",
  "ineligible",
  "replied",
  "ordered",
  "active_elsewhere",
  "inactive",
  "out_of_audience",
  "conversation_conflict",
] as const;
export type SkipReason = (typeof SKIP_REASONS)[number];

const SKIP_REASON_LABELS: Record<SkipReason, string> = {
  no_email: "No usable email address",
  suppressed: "Address suppressed",
  ineligible: "No consent (real sending only)",
  replied: "Replied before",
  ordered: "Ordered before",
  active_elsewhere: "In another sequence",
  inactive: "Business no longer active",
  out_of_audience: "Outside the audience",
  conversation_conflict: "Conversation already used for real email",
};

export const EXCLUSION_KINDS = ["industry", "name_keyword", "domain", "domain_suffix", "chain"] as const;
export type ExclusionKind = (typeof EXCLUSION_KINDS)[number];

export const EXCLUSION_KIND_LABELS: Record<ExclusionKind, string> = {
  industry: "Industry",
  name_keyword: "Name contains",
  domain: "Domain",
  domain_suffix: "Domain ending",
  chain: "Chain (shared website)",
};

export const EXCLUSION_KIND_HINTS: Record<ExclusionKind, string> = {
  industry: "An industry key, such as legal.",
  name_keyword: "A whole word or phrase in the business name, such as solicitors or harvey norman.",
  domain: "The website or email domain, exactly or as a parent, such as telstra.com.au.",
  domain_suffix: "Any domain ending in it, such as gov.au.",
  chain: "A website shared by at least this many businesses (2 to 1,000).",
};

export const EXCLUSION_REASON_LABELS: Record<string, string> = {
  law_firm: "Law firm",
  enterprise: "Major enterprise",
  government: "Government",
  education: "Education",
  chain: "Chain or franchise",
};

export function exclusionReasonLabel(key: string): string {
  return EXCLUSION_REASON_LABELS[key] ?? key.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());
}

/** "excluded:law_firm" reads "Excluded: law firm". */
export function skipReasonLabel(reason: string): string {
  if (reason.startsWith("excluded:")) return `Excluded: ${exclusionReasonLabel(reason.slice("excluded:".length)).toLowerCase()}`;
  return SKIP_REASON_LABELS[reason as SkipReason] ?? reason.replace(/_/g, " ");
}
