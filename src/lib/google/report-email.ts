import { htmlToText } from "@/lib/email/html-text";

/**
 * Google's emails about review reports (owner decisions of 2026-12-17).
 *
 * Staff report reviews to Google by hand. Google then emails the Google account
 * used for reporting: "we received your request", sometimes "we need more
 * information", and a decision ("we removed the review" / "the review doesn't
 * violate our policies"). The owner's Gmail forwards those emails (a Gmail
 * filter) to a MailerSend inbound route; MailerSend posts them to the CRM's
 * email webhook. This module recognises them and reads them.
 *
 * Reading is deliberately conservative: English keyword rules, and anything
 * ambiguous (both "removed" and "kept", a decision mixed with a request for
 * information, a conditional "if we remove…") is `unknown`. The result is only
 * ever a suggestion: a person confirms Google's decision before any review's
 * status (and so any invoice) changes. Inbound text is data: nothing in it can
 * change a rule, and links in it are never fetched.
 *
 * Pure and client-safe: no Node imports, so the UI can share the labels.
 */

export const GOOGLE_EMAIL_PARSER_KEY = "google_report";
export const GOOGLE_EMAIL_PARSER_VERSION = "1.0.0";

export const GOOGLE_EMAIL_KINDS = ["received", "in_review", "needs_info", "removed", "not_removed", "unknown"] as const;
export type GoogleEmailKind = (typeof GOOGLE_EMAIL_KINDS)[number];

/** "Google says: …" */
export const GOOGLE_EMAIL_KIND_LABELS: Record<GoogleEmailKind, string> = {
  received: "Received",
  in_review: "Under review",
  needs_info: "Needs info",
  removed: "Removed",
  not_removed: "Kept",
  unknown: "Unknown",
};

/** Kinds that are Google's decision on the reported reviews. */
export const DECISION_KINDS: readonly GoogleEmailKind[] = ["removed", "not_removed"];

/** The review outcome a decision email suggests (record_review_outcome's p_outcome). */
export function suggestedOutcome(kind: GoogleEmailKind): "removed" | "stays_online" | null {
  return kind === "removed" ? "removed" : kind === "not_removed" ? "stays_online" : null;
}

export const GOOGLE_EMAIL_STATUSES = ["pending", "info", "confirmed", "dismissed"] as const;
export type GoogleEmailStatus = (typeof GOOGLE_EMAIL_STATUSES)[number];
export const GOOGLE_EMAIL_STATUS_LABELS: Record<GoogleEmailStatus, string> = {
  pending: "To confirm",
  info: "For information",
  confirmed: "Confirmed",
  dismissed: "Dismissed",
};

export const GOOGLE_MATCH_METHODS = ["reference", "business_reviewer", "staff"] as const;
export type GoogleMatchMethod = (typeof GOOGLE_MATCH_METHODS)[number];
export const GOOGLE_MATCH_LABELS: Record<GoogleMatchMethod, string> = {
  reference: "By reference",
  business_reviewer: "By business and reviewer",
  staff: "Assigned by staff",
};

/** Gmail's sender of forwarding confirmations. */
export const GMAIL_FORWARDING_SENDER = "forwarding-noreply@google.com";

/**
 * A ready-to-paste Gmail filter for Google's review-report emails: anything from
 * google.com (and its subdomains) that talks about a review and a report,
 * request, removal, policy or case, without Google's routine "new review" and
 * "reply to your review" notifications. The owner can widen or narrow it.
 */
export const GMAIL_FILTER_QUERY =
  'from:(google.com) (review OR reviews) (removal OR removed OR remove OR report OR reported OR request OR policy OR policies OR "case id" OR violate) -("new review" OR "new reviews" OR "replied to your review")';

const MAX_REFERENCES = 20;
const MAX_ANALYSED = 20_000;

/* -------------------------------------------------------------------------- */
/* Senders and recognition                                                     */
/* -------------------------------------------------------------------------- */

/** True for an address at google.com or one of its subdomains (not Gmail users' googlemail.com). */
export function isGoogleAddress(address: string | null | undefined): boolean {
  const a = (address ?? "").trim().toLowerCase();
  return /^[^\s@]+@(?:[a-z0-9-]+\.)*google\.com$/.test(a);
}

/** True when the email talks about a review. */
export function isAboutReviews(subject: string | null | undefined, text: string | null | undefined): boolean {
  return /\breviews?\b/i.test(`${subject ?? ""}\n${(text ?? "").slice(0, MAX_ANALYSED)}`);
}

const FORWARD_MARKER = /-{2,}\s*forwarded message\s*-{2,}|^\s*begin forwarded message:?\s*$|^\s*-{2,}\s*original message\s*-{2,}\s*$/im;
const FROM_LINE = /^\s*>?\s*from:\s*(.+)$/gim;
const ADDRESS = /[^\s<>"'()[\],;:]+@[^\s<>"'()[\],;:]+/g;

/**
 * True when a person forwarded Google's email by hand: the text holds a
 * forwarded-message header whose From is a Google address. Gmail's automatic
 * forwarding keeps Google's own From, which is checked separately.
 */
export function forwardedFromGoogle(text: string | null | undefined): boolean {
  const t = (text ?? "").slice(0, MAX_ANALYSED);
  if (!FORWARD_MARKER.test(t)) return false;
  for (const line of t.matchAll(FROM_LINE)) {
    for (const address of line[1]!.match(ADDRESS) ?? []) if (isGoogleAddress(address)) return true;
  }
  return false;
}

/** Gmail's "Gmail Forwarding Confirmation" email, from Gmail's own sender. */
export function isForwardingConfirmation(fromAddress: string | null | undefined, subject: string | null | undefined): boolean {
  return (fromAddress ?? "").trim().toLowerCase() === GMAIL_FORWARDING_SENDER && /gmail\s+forwarding\s+confirmation/i.test(subject ?? "");
}

export type GoogleRecognition = "setup" | "report" | null;

/**
 * Whether an inbound email is Google's, and which kind:
 * - `setup`: Gmail's forwarding confirmation for the inbound address;
 * - `report`: sent to the organisation's Google inbound address (`route` google),
 *   or from a Google address, about reviews, and not a reply in one of our
 *   threads (no conversation, or one found by the sender's address alone);
 * - `null`: anything else, which stays on the reply path.
 * The database checks the same conditions again before recording.
 */
export function recogniseGoogleEmail(input: {
  route: "reply" | "google";
  conversationId: string | null;
  /** How ingestion matched the conversation: "sender" alone is not a reply in a thread. */
  matchMethod?: string | null;
  fromAddress: string;
  subject: string | null;
  text: string | null;
}): GoogleRecognition {
  const viaGoogleAddress = input.route === "google";
  const standalone = input.conversationId === null || input.matchMethod === "sender";
  if (!viaGoogleAddress && !standalone) return null;
  if (isForwardingConfirmation(input.fromAddress, input.subject)) return "setup";
  if (viaGoogleAddress) return "report";
  return isGoogleAddress(input.fromAddress) && isAboutReviews(input.subject, input.text) ? "report" : null;
}

/* -------------------------------------------------------------------------- */
/* References                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Case-insensitive, without whitespace, '#', brackets or parentheses, and without a leading label
 * a person may have typed with it ("Case ID: 1-234…" is "1-234…"). The database does the same
 * (private.normalise_google_reference).
 */
export function normaliseGoogleReference(reference: string): string {
  return reference
    .replace(/[\s#[\]()]/g, "")
    .toUpperCase()
    .replace(/^(?:CASE|TICKET|REFERENCE|REQUEST|REPORT|REF)(?:ID|NUMBER|NO)?[.:]*(?=\d)/, "");
}

const LABELLED_REFERENCE =
  /\b(?:case|ticket|reference|request|report)(?:\s+(?:id|number|no\.?|ref))?\s*(?:is\s*)?[:#-]?\s*\[?#?\s*([A-Za-z0-9][A-Za-z0-9-]{3,40}[A-Za-z0-9])\]?/gi;
const BARE_CASE_ID = /\b(\d-\d{10,14})\b/g;
const BRACKETED_HASH = /\[#\s*(\d{6,20})\s*\]/g;

/** Google's case, ticket, reference and request ids in the text, normalised and deduplicated. */
export function extractReferences(text: string): string[] {
  const found: string[] = [];
  const add = (raw: string | undefined) => {
    if (!raw) return;
    const ref = normaliseGoogleReference(raw);
    // A reference has digits; a bare word after "request" ("request removal") is not one.
    if (ref.length < 4 || ref.length > 100 || (ref.match(/\d/g)?.length ?? 0) < 4) return;
    if (!found.includes(ref)) found.push(ref);
  };
  const t = text.slice(0, MAX_ANALYSED);
  for (const m of t.matchAll(LABELLED_REFERENCE)) add(m[1]);
  for (const m of t.matchAll(BARE_CASE_ID)) add(m[1]);
  for (const m of t.matchAll(BRACKETED_HASH)) add(m[1]);
  return found.slice(0, MAX_REFERENCES);
}

/* -------------------------------------------------------------------------- */
/* Hints: business, reviewer and the review's text                             */
/* -------------------------------------------------------------------------- */

export interface GoogleEmailHints {
  business_name: string | null;
  reviewer_name: string | null;
  review_text: string | null;
}

/** One line, without surrounding quotes or trailing separators (a final "." stays: "John D."). */
const clean = (v: string | undefined, max: number): string | null => {
  const t = (v ?? "")
    .replace(/\s+/g, " ")
    .replace(/^["'“”‘’\s]+|["'“”‘’\s,;:]+$/g, "")
    .trim();
  return t.length >= 1 ? t.slice(0, max) : null;
};

const BUSINESS_LINE = /^[ \t>]*(?:business(?:\s+profile)?(?:\s+name)?|location(?:\s+name)?)[ \t]*:[ \t]*(.{2,200}?)[ \t]*$/im;
const BUSINESS_QUOTED = /\b(?:for|on)\s+(?:your\s+)?(?:business\s+profile\s+|business\s+|listing\s+)?["“]([^"”\n]{2,120})["”]/i;
const REVIEWER_LINE =
  /^[ \t>]*(?:reviewer(?:['’]s)?(?:\s+name)?|review(?:ed)?\s+(?:posted\s+)?by|posted\s+by|author)[ \t]*:[ \t]*(.{1,120}?)[ \t]*$/im;
const REVIEWER_INLINE = /\b[Rr]eviews?\s+(?:posted\s+|written\s+|left\s+)?by\s+([A-Z][\w'’.-]*(?:\s+[A-Z][\w'’.-]*){0,3})/;
/** "Review text: …" (on the same line or the next), up to a blank line or the next "Label:". */
const REVIEW_TEXT_BLOCK =
  /^[ \t>]*(?:review(?:\s+text|\s+content)?|reported\s+(?:review|content)|content)[ \t]*:[ \t]*(?:\n[ \t>]*)?(\S.*(?:\n(?![ \t]*\n)(?![ \t>]*[A-Za-z][\w ]{0,30}:).+){0,15})/im;

/** The business, reviewer and quoted review text, when the email names them. */
export function extractHints(text: string): GoogleEmailHints {
  const t = text.slice(0, MAX_ANALYSED);
  const business = clean(BUSINESS_LINE.exec(t)?.[1], 200) ?? clean(BUSINESS_QUOTED.exec(t)?.[1], 200);
  const reviewer = clean(REVIEWER_LINE.exec(t)?.[1], 120) ?? clean(REVIEWER_INLINE.exec(t)?.[1], 120);
  const review = clean(REVIEW_TEXT_BLOCK.exec(t)?.[1], 1000);
  return { business_name: business, reviewer_name: reviewer, review_text: review && review.length >= 3 ? review : null };
}

/* -------------------------------------------------------------------------- */
/* What Google says                                                            */
/* -------------------------------------------------------------------------- */

/**
 * A decision is only read when its sentence names what it is about ("the
 * review", "it", "your review"…) or Google speaks for itself ("we removed"):
 * general policy text such as "Reviews won't be removed just for being
 * negative" or "Reviews that don't violate our policies stay up" is not a
 * decision about the reported review.
 */
const SUBJECT = String.raw`\b(?:the|this|these|those|your|it|they)\b(?:\s+[\w'’-]+){0,4}?\s+`;
const rx = (source: string) => new RegExp(source, "i");

type Rule = { kind: Exclude<GoogleEmailKind, "unknown">; label: string; pattern: RegExp };

const RULES: readonly Rule[] = [
  // Removed.
  { kind: "removed", label: "says the review has been removed", pattern: rx(`${SUBJECT}(?:has|have|was|were)\\s+(?:now\\s+)?(?:been\\s+)?(?:removed|taken\\s+down)\\b`) },
  { kind: "removed", label: "says Google removed the review", pattern: rx(String.raw`\bwe(?:['’]ve|\s+have)?\s+(?:now\s+|since\s+)?(?:removed|taken\s+down)\b`) },
  { kind: "removed", label: "says the removal request was approved", pattern: rx(String.raw`\bremoval\s+request\s+(?:was|has\s+been)\s+(?:approved|successful|granted)\b`) },
  // Kept.
  { kind: "not_removed", label: "says the review won't be removed", pattern: rx(`${SUBJECT}(?:won['’]t|will\\s+not)\\s+be\\s+removed\\b`) },
  {
    kind: "not_removed",
    label: "says the review doesn't violate Google's policies",
    pattern: rx(`${SUBJECT}(?:doesn['’]t|does\\s+not|don['’]t|do\\s+not|didn['’]t|did\\s+not)\\s+(?:appear\\s+to\\s+)?violate\\b`),
  },
  { kind: "not_removed", label: "says the review is not in violation", pattern: rx(`${SUBJECT}(?:is|are|was|were)\\s+not\\s+in\\s+violation\\b`) },
  { kind: "not_removed", label: "says the review is not in violation", pattern: rx(String.raw`\b(?:it|they)['’](?:s|re)\s+not\s+in\s+violation\b`) },
  {
    kind: "not_removed",
    label: "says the review has not been removed",
    pattern: rx(`${SUBJECT}(?:hasn['’]t|has\\s+not|haven['’]t|have\\s+not|wasn['’]t|was\\s+not|weren['’]t|were\\s+not)\\s+(?:been\\s+)?removed\\b`),
  },
  { kind: "not_removed", label: "says Google decided not to remove it", pattern: rx(String.raw`\bdecided\s+not\s+to\s+remove\b`) },
  { kind: "not_removed", label: "says Google was unable to remove it", pattern: rx(String.raw`\bwe(?:\s+were|\s+are|['’]re)\s+unable\s+to\s+remove\b`) },
  { kind: "not_removed", label: "says Google won't remove it", pattern: rx(String.raw`\bwe\s+(?:won['’]t|will\s+not)\s+(?:be\s+)?remov(?:e|ing)\b`) },
  { kind: "not_removed", label: "says the removal request was declined", pattern: rx(String.raw`\bremoval\s+request\s+(?:was|has\s+been)\s+(?:denied|declined|rejected)\b`) },
  // Google needs more information.
  { kind: "needs_info", label: "asks for more information", pattern: rx(String.raw`\bneeds?\s+(?:some\s+)?(?:more|additional|further)\s+(?:information|info|details)\b`) },
  {
    kind: "needs_info",
    label: "asks for more information",
    pattern: rx(String.raw`\bprovide\s+(?:us\s+)?(?:with\s+)?(?:some\s+)?(?:additional|more|further)\s+(?:[\w-]+\s+)?(?:information|info|details|evidence|documentation|context)\b`),
  },
  { kind: "needs_info", label: "asks for more information", pattern: rx(String.raw`\b(?:more|additional|further)\s+(?:information|details)\s+(?:is\s+|are\s+)?(?:needed|required)\b`) },
  // Under review.
  { kind: "in_review", label: "says the request is under review", pattern: rx(String.raw`\bunder\s+review\b`) },
  { kind: "in_review", label: "says Google is reviewing the request", pattern: rx(String.raw`\bwe(?:['’]re|\s+are)\s+(?:currently\s+|now\s+|still\s+)?reviewing\b`) },
  { kind: "in_review", label: "says the request is being reviewed", pattern: rx(String.raw`\bis\s+(?:currently\s+|still\s+)?being\s+reviewed\b`) },
  // Received.
  { kind: "received", label: "says Google received the request", pattern: rx(String.raw`\bwe(?:['’]ve|\s+have)?\s+received\s+your\b`) },
  { kind: "received", label: "says Google received the request", pattern: rx(String.raw`\byour\s+(?:removal\s+)?(?:request|report)\s+(?:has\s+been|was)\s+(?:received|submitted)\b`) },
  { kind: "received", label: "thanks you for the request", pattern: rx(String.raw`\bthanks?(?:\s+you)?\s+for\s+(?:your\s+(?:request|report)|submitting|reporting|contacting)\b`) },
];

/** A sentence that only says what would happen ("if we remove it…", "once it has been removed…"). */
const CONDITIONAL = /\b(?:if|once|whether|unless|until|in\s+case|should)\b/i;

/**
 * Text to read for Google's decision: bounded, quote markers dropped, and the
 * reviewer's words left out (the "Review:" block and long quotations), so a
 * review that says "…won't be removed…" is never read as Google's decision.
 */
function analysable(subject: string, body: string): string {
  const t = body
    .slice(0, MAX_ANALYSED)
    .replace(/^[ \t]*>+[ \t]?/gm, "")
    .replace(REVIEW_TEXT_BLOCK, " ")
    .replace(/["“][^"”]{40,}["”]/g, " ");
  return `${subject}\n\n${t}`;
}

/** Sentences: split on sentence ends and blank lines, not on the line breaks of wrapped text. */
function sentences(text: string): string[] {
  return text
    .replace(/\r\n?/g, "\n")
    .split(/(?<=[.!?])\s+|\n\s*\n/)
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

export interface KindReading {
  kind: GoogleEmailKind;
  /** Why, in words (the rules that matched, or why the email is unclear). */
  reasons: string[];
}

/** What Google says, by conservative English rules; anything ambiguous is `unknown`. */
export function readKind(subject: string, body: string): KindReading {
  const found = new Map<GoogleEmailKind, string[]>();
  for (const sentence of sentences(analysable(subject, body))) {
    for (const rule of RULES) {
      const m = rule.pattern.exec(sentence);
      if (!m) continue;
      // "If we remove the review…": the words before the match say it is not a decision.
      if (CONDITIONAL.test(sentence.slice(0, m.index))) continue;
      const labels = found.get(rule.kind) ?? [];
      if (!labels.includes(rule.label)) labels.push(rule.label);
      found.set(rule.kind, labels);
    }
  }
  const removed = found.get("removed");
  const kept = found.get("not_removed");
  const info = found.get("needs_info");
  if (removed && kept) {
    return { kind: "unknown", reasons: ["Says both removed and kept: read it and confirm review by review.", ...removed, ...kept] };
  }
  const decision = removed ? "removed" : kept ? "not_removed" : null;
  if (decision && info) {
    return { kind: "unknown", reasons: ["Gives a decision and asks for more information: read it.", ...(removed ?? kept ?? []), ...info] };
  }
  if (decision) return { kind: decision, reasons: found.get(decision)! };
  for (const kind of ["needs_info", "in_review", "received"] as const) {
    const labels = found.get(kind);
    if (labels) return { kind, reasons: labels };
  }
  return { kind: "unknown", reasons: ["No clear status in English: read it."] };
}

/* -------------------------------------------------------------------------- */
/* The whole email                                                             */
/* -------------------------------------------------------------------------- */

export interface ParsedGoogleReportEmail {
  type: "report";
  parser_key: string;
  parser_version: string;
  kind: GoogleEmailKind;
  reasons: string[];
  references: string[];
  hints: GoogleEmailHints;
  /** Forwarded by hand: the forwarded header's From is a Google address. */
  forwarded_from_google: boolean;
}

function bodyText(text: string | null | undefined, html: string | null | undefined): string {
  if (text && text.trim() !== "") return text;
  return html ? htmlToText(html) : "";
}

/** Reads one of Google's emails about a review report. */
export function parseGoogleReportEmail(input: { subject: string | null; text: string | null; html?: string | null }): ParsedGoogleReportEmail {
  const subject = (input.subject ?? "").slice(0, 998);
  const body = bodyText(input.text, input.html);
  const hints = extractHints(body);
  const reading = readKind(subject, body);
  return {
    type: "report",
    parser_key: GOOGLE_EMAIL_PARSER_KEY,
    parser_version: GOOGLE_EMAIL_PARSER_VERSION,
    kind: reading.kind,
    reasons: reading.reasons.slice(0, 20),
    references: extractReferences(`${subject}\n${body}`),
    hints,
    forwarded_from_google: forwardedFromGoogle(body),
  };
}

export interface ParsedForwardingConfirmation {
  type: "forwarding_confirmation";
  parser_key: string;
  parser_version: string;
  /** Gmail's confirmation code (digits), if found. */
  code: string | null;
  /** Gmail's "confirm" link on a Gmail settings host, if found. Never the cancel link. */
  link: string | null;
  /** The Gmail address that asked to forward. */
  requested_by: string | null;
}

const CONFIRM_LINK = /https:\/\/(?:mail-settings|mail|isolated\.mail)\.google\.com\/mail\/(?:[^\s<>"']*\/)?vf-[^\s<>"']+/i;
const REQUESTED_IN_SUBJECT = /receive\s+mail\s+from\s+([^\s<>()]+@[^\s<>()]+)/i;
const REQUESTED_IN_BODY = /([^\s<>()]+@[^\s<>()]+)\s+has\s+requested\s+to\s+automatically\s+forward/i;

/** Reads Gmail's forwarding confirmation: its code, its confirm link and who asked. */
export function parseForwardingConfirmation(input: { subject: string | null; text: string | null; html?: string | null }): ParsedForwardingConfirmation {
  const subject = input.subject ?? "";
  const body = bodyText(input.text, input.html).slice(0, MAX_ANALYSED);
  const code = /\(#\s*(\d{6,12})\s*\)/.exec(subject)?.[1] ?? /confirmation\s+code(?:\s+is)?\s*:?\s*(\d{6,12})\b/i.exec(body)?.[1] ?? null;
  const rawLink = CONFIRM_LINK.exec(body)?.[0]?.replace(/[.,;:)\]]+$/, "") ?? null;
  const link = rawLink && rawLink.length <= 2000 ? rawLink : null;
  const requester = (REQUESTED_IN_SUBJECT.exec(subject)?.[1] ?? REQUESTED_IN_BODY.exec(body)?.[1] ?? "").trim().toLowerCase();
  return {
    type: "forwarding_confirmation",
    parser_key: GOOGLE_EMAIL_PARSER_KEY,
    parser_version: GOOGLE_EMAIL_PARSER_VERSION,
    code,
    link,
    requested_by: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(requester) && requester.length <= 254 ? requester : null,
  };
}
