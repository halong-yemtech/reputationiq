import type { InboundCategory } from "./variables";

/**
 * Deterministic classification of inbound replies (Phase 4). It recognises
 * only what is safe to act on without judgement: requests to change payment
 * details (always escalated), unsubscribe requests, complaints, automatic
 * replies and clear refusals. Everything else goes to a person ("unknown");
 * AI classification of interest, price questions and negotiation arrives in
 * Phase 5. Inbound text is data: nothing in it can change a rule.
 */
export const INBOUND_CLASSIFIER_KEY = "rules";
export const INBOUND_CLASSIFIER_VERSION = "1.0.0";

export interface InboundClassification {
  category: InboundCategory;
  reasons: string[];
  classifier_key: string;
  classifier_version: string;
}

/** The new part of a reply: quoted history, our footer and signatures are dropped first. */
export function newReplyText(text: string): string {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const out: string[] = [];
  for (const line of lines) {
    const t = line.trim();
    if (/^on\b.+\bwrote:?$/i.test(t) || /^-{2,}\s*original message\s*-{2,}$/i.test(t) || /^from:\s.+/i.test(t)) break;
    if (t === "--" || t === "-- ") break;
    if (t.startsWith(">")) continue;
    out.push(line);
  }
  return out.join("\n").trim();
}

const SECURITY = [
  /\b(new|updated?|changed?|different|revised)\s+(bank|banking|account|payment)\s+(details|account|information|info|number)\b/i,
  /\b(bank|banking|payment|account)\s+(details|information)\s+(have|has)\s+(changed|been updated)\b/i,
  /\bplease\s+(update|change|use)\s+(our|my|the)\s+(new\s+)?(bank|banking|payment|account)\b/i,
  /\b(bsb|account number)\b[^.\n]{0,60}\b(changed?|new|update[ds]?)\b/i,
];
const UNSUBSCRIBE = [
  /\bunsubscribe\b/i,
  /\b(remove|delete)\s+(me|us|my (email|address)|this (email|address))\s+(from|off)\b/i,
  /\btake\s+(me|us)\s+off\b/i,
  /\bstop\s+(emailing|e-?mailing|sending|contacting|messaging)\b/i,
  /\bdo\s*n[o']t\s+(email|contact|message)\s+(me|us)\b/i,
  /\bopt[\s-]?out\b/i,
];
const COMPLAINT = [/\bspam(ming)?\b/i, /\breport(ed|ing)?\s+(you|this|your)\b/i, /\bharass(ing|ment)?\b/i, /\bacma\b/i];
const OUT_OF_OFFICE = [
  /\bout\s+of\s+(the\s+)?office\b/i,
  /\bon\s+(annual\s+|parental\s+|sick\s+)?leave\b/i,
  /\baway\s+(from\s+the\s+office\s+)?until\b/i,
  /\bcurrently\s+(away|unavailable)\b/i,
];
const AUTO_REPLY = [/\bauto(matic|mated)?[\s-]?(reply|response)\b/i, /\bthis\s+is\s+an\s+automated\b/i];
const NOT_INTERESTED = [
  /\bnot\s+interested\b/i,
  /\bno\s+thank(s| you)\b/i,
  /\bwe\s+(don'?t|do\s+not)\s+need\b/i,
  /\bnot\s+for\s+us\b/i,
];

const hit = (patterns: RegExp[], text: string) => patterns.some((p) => p.test(text));

export function classifyInbound(input: { subject: string | null; text: string | null; autoSubmitted: boolean }): InboundClassification {
  const body = newReplyText(input.text ?? "");
  const subject = input.subject ?? "";
  const both = `${subject}\n${body}`;
  const result = (category: InboundCategory, ...reasons: string[]): InboundClassification => ({
    category,
    reasons,
    classifier_key: INBOUND_CLASSIFIER_KEY,
    classifier_version: INBOUND_CLASSIFIER_VERSION,
  });

  if (hit(SECURITY, both)) {
    return result(
      "potential_security_threat",
      "Asks to change bank or payment details. Nothing is changed from email; verify by phone using known details.",
    );
  }
  if (input.autoSubmitted || hit(AUTO_REPLY, subject)) {
    return hit(OUT_OF_OFFICE, both)
      ? result("out_of_office", "Automatic out-of-office reply.")
      : result("automatic_reply", "Marked as an automatic reply.");
  }
  if (hit(OUT_OF_OFFICE, both) && body.length < 600) return result("out_of_office", "Out-of-office wording.");
  if (hit(UNSUBSCRIBE, body)) return result("unsubscribe", "Asks not to be emailed again.");
  if (hit(COMPLAINT, body)) return result("complaint", "Complaint wording (spam, harassment or a report).");
  if (hit(NOT_INTERESTED, body)) return result("not_interested", "Declines the service.");
  return result("unknown", "Needs a person: replies are classified by AI from Phase 5.");
}
