import type { AssessmentInput, EvidenceSpan, ReviewAssessmentOutput, ReviewAssessor } from "./assessment";
import { reviewAssessmentSchema } from "./assessment";
import {
  CLASSIFICATION_INFO,
  CLASSIFICATION_PRECEDENCE,
  type Classification,
  type ComplaintCategory,
  type Confidence,
  type Sentiment,
} from "./classification";

/**
 * Rules assessor, version 1.1: a deterministic screening baseline.
 *
 * It looks for phrases that commonly indicate a potential breach of published
 * review policies (threats, extortion, personal information, links, claims of
 * never having been a customer, and so on) and records where it found them.
 * It is deliberately conservative:
 *
 * - The star rating is used for sentiment, and to rule out positive reviews.
 *   A low rating never makes a review "eligible". A review rated 4 or 5 stars
 *   is never a potential case (1.1.0): the business is our client and does
 *   not dispute its own positive reviews. What the rules matched is kept as
 *   secondary classifications and reasons.
 * - Without a matching rule, a negative review is a genuine complaint, which
 *   is never eligible. Accusations and legal threats go to legal review, not
 *   to a policy report.
 * - Every potential violation needs a person to verify it before it counts
 *   anywhere (opportunity compliance, and later outreach and cases).
 * - Confidence is an ordinal label for triage, not a probability.
 *
 * Keyword rules miss paraphrases and misread sarcasm, quotes and context.
 * They are a first pass to prioritise human review, nothing more.
 */
interface Rule {
  id: string;
  classification: Classification;
  label: string;
  confidence: Confidence;
  pattern: RegExp;
}

const A = "['’]"; // straight or curly apostrophe

const RULES: readonly Rule[] = [
  // Threats
  {
    id: "threat.violence",
    classification: "threatening_content",
    label: "States an intention to harm or retaliate",
    confidence: "high",
    pattern: new RegExp(
      `\\b(?:i|we)(?:${A}ll| will| am going to| are going to|${A}m going to|${A}re going to)\\s+(?:hurt|kill|smash|burn|destroy|find|get|come for|make you pay)\\b`,
      "giu",
    ),
  },
  {
    id: "threat.know_where",
    classification: "threatening_content",
    label: "Says they know where someone lives",
    confidence: "high",
    pattern: /\bknow where (?:you|he|she|they) li(?:ve|ves)\b/giu,
  },
  {
    id: "threat.warning",
    classification: "threatening_content",
    label: "Menacing warning",
    confidence: "medium",
    pattern: new RegExp(`\\b(?:watch your back|you(?:${A}ll| will) regret (?:this|it))\\b`, "giu"),
  },
  // Hate speech (synthetic data uses a bracketed placeholder, never a real slur)
  {
    id: "hate.placeholder",
    classification: "hate_speech",
    label: "Slur placeholder in synthetic data",
    confidence: "medium",
    pattern: /\[(?:slur|epithet)[^\]]{0,80}\]/giu,
  },
  {
    id: "hate.go_back",
    classification: "hate_speech",
    label: "Tells someone to go back where they came from",
    confidence: "medium",
    pattern: /\bgo back to (?:your|where (?:you|they) came from)\b/giu,
  },
  {
    id: "hate.people_like",
    classification: "hate_speech",
    label: "Generalises about a group of people",
    confidence: "medium",
    pattern: new RegExp(`\\bpeople like (?:you|them|that) (?:shouldn${A}?t|should not|don${A}?t belong)\\b`, "giu"),
  },
  // Extortion
  {
    id: "extortion.unless",
    classification: "potential_extortion",
    label: "Demands payment or a refund under threat",
    confidence: "high",
    pattern: /\bunless (?:you|they) (?:pay|refund|give|compensate|send)\b/giu,
  },
  {
    id: "extortion.remove_for_payment",
    classification: "potential_extortion",
    label: "Offers to change the review in exchange for payment",
    confidence: "high",
    pattern:
      /\b(?:(?:remove|delete|change|update|take down)\b[^.!?]{0,15}\b(?:review|rating)|take (?:this|my|the) (?:review|rating) down)\b[^.!?]{0,40}\b(?:if|once|when|after|unless) (?:you|they) (?:pay|refund|give)\b/giu,
  },
  {
    id: "extortion.more_reviews",
    classification: "potential_extortion",
    label: "Threatens more negative reviews",
    confidence: "medium",
    pattern: /\b(?:post|leave|write|posting|leaving|writing)\b[^.!?]{0,20}\b(?:more|again)\b[^.!?]{0,20}\b(?:bad|negative|1[- ]star|one[- ]star)\b[^.!?]{0,20}\breviews?\b/giu,
  },
  // Personal information
  {
    id: "pii.mobile",
    classification: "inappropriate_personal_information",
    label: "Contains a mobile number",
    confidence: "medium",
    pattern: /(?:\+?61[\s-]?|\b0)4\d{2}[\s-]?\d{3}[\s-]?\d{3}\b/gu,
  },
  {
    id: "pii.email",
    classification: "inappropriate_personal_information",
    label: "Contains an email address",
    confidence: "medium",
    pattern: /\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/giu,
  },
  {
    id: "pii.address",
    classification: "inappropriate_personal_information",
    label: "Discloses where someone lives or their contact details",
    confidence: "medium",
    pattern: /\b(?:lives (?:at|on)|home address|(?:his|her|their) (?:home|house|address|phone number|mobile|number) is)\b/giu,
  },
  // Harassment
  {
    id: "harass.directed",
    classification: "harassment",
    label: "Insults a person directly",
    confidence: "medium",
    pattern:
      /\b(?:the owner|the manager|the boss|she|he|you) (?:is|are) (?:a |an )?(?:idiot|moron|loser|imbecile|disgrace|pig|cow|clown)\b/giu,
  },
  {
    id: "harass.insult",
    classification: "harassment",
    label: "Personal insult",
    confidence: "low",
    pattern: /\b(?:idiot|moron|imbecile|loser|pathetic excuse for a)\b/giu,
  },
  // Impersonation
  {
    id: "impersonation.claims_role",
    classification: "impersonation",
    label: "Claims to be the owner or staff in a customer review",
    confidence: "medium",
    pattern: new RegExp(`\\b(?:i am|i${A}m|this is) (?:the )?(?:owner|manager|director) (?:of|at|here)\\b`, "giu"),
  },
  {
    id: "impersonation.posting_as",
    classification: "impersonation",
    label: "Says they are posting as someone else",
    confidence: "medium",
    pattern: /\b(?:posting|writing) (?:this )?(?:as|on behalf of|for) (?:my|the) (?:boss|owner|manager|company)\b|\bpretending to be\b/giu,
  },
  // Conflict of interest
  {
    id: "coi.competitor",
    classification: "potential_conflict_of_interest",
    label: "Reviewer says they run a competing business",
    confidence: "medium",
    pattern: /\b(?:i|we) (?:own|run|manage|operate) (?:a |an |the )?(?:competing|rival|competitor|similar) (?:business|company|shop|firm)\b/giu,
  },
  {
    id: "coi.employee",
    classification: "potential_conflict_of_interest",
    label: "Reviewer says they are a current or former employee",
    confidence: "medium",
    pattern:
      /\b(?:former|ex-?|previous) (?:employee|staff member|worker|apprentice)\b|\bused to work (?:here|there|for (?:them|this|the))\b|\bmy (?:former|ex-?) (?:boss|employer)\b/giu,
  },
  // Fake engagement
  {
    id: "fake.never_customer",
    classification: "potential_fake_engagement",
    label: "Says they were never a customer",
    confidence: "medium",
    pattern: new RegExp(
      `\\b(?:never (?:been|used|visited|went|dealt with)|haven${A}?t (?:been|used|visited)|didn${A}?t (?:use|visit) (?:them|this|the))\\b`,
      "giu",
    ),
  },
  {
    id: "fake.hearsay",
    classification: "potential_fake_engagement",
    label: "Based on what someone else said",
    confidence: "low",
    pattern: /\b(?:heard (?:from|that)|a friend (?:told|said)|my (?:friend|neighbour|neighbor) (?:said|told))\b/giu,
  },
  {
    id: "fake.paid",
    classification: "potential_fake_engagement",
    label: "Mentions being paid or asked to write the review",
    confidence: "medium",
    pattern: /\b(?:paid|asked|offered)\b[^.!?]{0,30}\b(?:to (?:write|leave|post)|for)\b[^.!?]{0,10}\b(?:review|rating)\b/giu,
  },
  // Spam
  {
    id: "spam.link",
    classification: "potential_spam",
    label: "Contains a link or web address",
    confidence: "medium",
    pattern: /(?:\bhttps?:\/\/|\bwww\.)\S+|\b[a-z0-9-]+\.(?:com|net|org|info|biz|example)(?:\.au)?\b/giu,
  },
  {
    id: "spam.promo",
    classification: "potential_spam",
    label: "Promotional wording",
    confidence: "medium",
    pattern: /\b(?:use (?:my )?code|discount code|promo code|click here|buy now|visit (?:my|our) (?:site|website|page|channel)|follow me|dm me)\b/giu,
  },
  // Off-topic
  {
    id: "offtopic.unrelated",
    classification: "off_topic",
    label: "Says it is not about this business",
    confidence: "medium",
    pattern: /\b(?:nothing to do with (?:this|the) (?:business|shop|company|place)|not about (?:this|the) (?:business|shop|company)|wrong (?:business|place|listing))\b/giu,
  },
  {
    id: "offtopic.politics",
    classification: "off_topic",
    label: "Political or unrelated commentary",
    confidence: "low",
    pattern: /\b(?:election|politicians?|parliament|prime minister|vote (?:for|against))\b/giu,
  },
  // Legal: routed to legal review, never to a policy report
  {
    id: "legal.proceedings",
    classification: "potential_legal_issue",
    label: "Mentions legal action or the police",
    confidence: "medium",
    pattern:
      /\b(?:lawyers?|solicitors?|lawsuit|sue|suing|sued|court|tribunal|ncat|vcat|qcat|acat|small claims|police report|reported (?:them|this|it) to (?:the )?police)\b/giu,
  },
  {
    id: "legal.accusation",
    classification: "potential_legal_issue",
    label: "Accuses the business of a crime",
    confidence: "low",
    pattern: /\b(?:fraud|fraudulent|scam|scams|scammers?|illegal|illegally|criminals?|thie(?:f|ves)|stole|stolen|defamation)\b/giu,
  },
];

const NEGATIVE = new RegExp(
  [
    "\\b(?:late|delay(?:ed|s)?|waited|never (?:showed|turned up|called back|came back)|nobody called|rude|unprofessional",
    "overcharged|expensive|rip[- ]?off|poor|terrible|awful|worst|disappointed|disappointing|broken|damaged|dirty",
    "refund|complain(?:t|ed)?|not happy|unhappy|hard to get hold of|no response|failed|shoddy|hopeless",
    `(?:didn${A}?t|did not|would not|wouldn${A}?t) (?:work|fix|turn up|come back|recommend)|avoid|bad|not great)\\b`,
  ].join("|"),
  "giu",
);
const POSITIVE = new RegExp(
  `\\b(?:great|excellent|friendly|prompt|(?<!(?:n${A}?t|not) )recommend(?:ed)?|fantastic|helpful|professional|fair price|happy|amazing|thanks?|thank you|clearly)\\b`,
  "giu",
);

const CATEGORY_RULES: readonly [ComplaintCategory, RegExp][] = [
  ["hygiene_safety", /\b(?:dirty|unsafe|dangerous|injur\w*|food poisoning|cockroach\w*|mou?ld|unhygienic)\b/iu],
  ["billing", /\b(?:invoice\w*|charged|refund\w*|billing|payment)\b/iu],
  ["pricing", /\b(?:price\w*|expensive|overcharg\w*|quote\w*|rip[- ]?off|cost\w*)\b/iu],
  ["timeliness", /\b(?:late|delay\w*|wait\w*|never showed|turn(?:ed)? up|slow|on time|booked time)\b/iu],
  ["staff_behaviour", /\b(?:rude|unprofessional|attitude|arrogant|yelled)\b/iu],
  [
    "communication",
    new RegExp(`\\b(?:hard to get hold of|no response|nobody called|didn${A}?t (?:call|reply|respond)|call(?:ed)? back|communication|ignored)\\b`, "iu"),
  ],
  [
    "service_quality",
    new RegExp(`\\b(?:poor|botched|broken|failed|shoddy|quality|damage\\w*|terrible|awful|worst|(?:didn${A}?t|would not) (?:work|fix|come back))\\b`, "iu"),
  ],
];

const CONFIDENCE_RANK: Record<Confidence, number> = { low: 0, medium: 1, high: 2 };

const count = (pattern: RegExp, text: string) => [...text.matchAll(pattern)].length;

/** Code-point offset of a UTF-16 index, so offsets agree with Postgres char_length(). */
function codePoints(text: string, utf16Index: number): number {
  return Array.from(text.slice(0, utf16Index)).length;
}

function sentimentOf(rating: number, text: string): Sentiment {
  const negative = count(NEGATIVE, text);
  const positive = count(POSITIVE, text);
  if (rating >= 4) return negative > 0 ? "mixed" : "positive";
  if (rating <= 2) return positive > 0 && negative === 0 ? "mixed" : "negative";
  if (negative > 0 && positive > 0) return "mixed";
  if (negative > 0) return "negative";
  if (positive > 0) return "positive";
  return "neutral";
}

function complaintCategory(sentiment: Sentiment, text: string): ComplaintCategory {
  if (sentiment !== "negative" && sentiment !== "mixed") return "none";
  for (const [category, pattern] of CATEGORY_RULES) if (pattern.test(text)) return category;
  return "other";
}

/** The review's own words, without the "[Synthetic review]" label the mock adds. */
function contentWords(text: string): number {
  return text
    .replace(/^\[Synthetic review\]\s*/u, "")
    .split(/\s+/u)
    .filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}

export const RULES_ASSESSOR_KEY = "rules";
export const RULES_ASSESSOR_VERSION = "1.1.0";

export const rulesAssessor: ReviewAssessor = {
  key: RULES_ASSESSOR_KEY,
  version: RULES_ASSESSOR_VERSION,
  assess(input: AssessmentInput, now: Date): ReviewAssessmentOutput {
    const text = input.text ?? "";
    const ageDays = Math.max(0, Math.floor((now.getTime() - Date.parse(input.published_at)) / 86_400_000));
    const evidence: EvidenceSpan[] = [];
    const matched = new Map<Classification, { confidence: Confidence; labels: string[] }>();

    for (const rule of RULES) {
      for (const m of text.matchAll(rule.pattern)) {
        const start = codePoints(text, m.index);
        const end = start + Array.from(m[0]).length;
        if (evidence.length < 20) evidence.push({ rule: rule.id, label: rule.label, start, end });
        const entry = matched.get(rule.classification) ?? { confidence: "low" as Confidence, labels: [] };
        if (CONFIDENCE_RANK[rule.confidence] > CONFIDENCE_RANK[entry.confidence]) entry.confidence = rule.confidence;
        if (!entry.labels.includes(rule.label)) entry.labels.push(rule.label);
        matched.set(rule.classification, entry);
      }
    }

    const sentiment = sentimentOf(input.rating, text);
    const category = complaintCategory(sentiment, text);
    const ruleClasses = CLASSIFICATION_PRECEDENCE.filter((c) => matched.has(c));
    let classification: Classification;
    let confidence: Confidence;
    let reasons: string[];

    if (ruleClasses.length > 0) {
      classification = ruleClasses[0]!;
      const hit = matched.get(classification)!;
      confidence = hit.confidence;
      reasons = [...hit.labels];
    } else if (contentWords(text) < 4) {
      classification = "insufficient_information";
      confidence = "medium";
      reasons = [
        text ? "Too little text to assess." : "Rating only, no text.",
        "Not grounds for a dispute: nothing in the review can be confirmed.",
        "Only the business's records could show the reviewer was not a customer.",
      ];
    } else if (sentiment === "negative" || sentiment === "mixed") {
      classification = "genuine_customer_complaint";
      confidence = category === "other" ? "low" : "medium";
      reasons = ["Describes a negative experience; no policy breach identified.", "A low rating is not grounds for a report."];
    } else {
      classification = "no_identifiable_violation";
      confidence = "medium";
      reasons = ["No policy breach identified."];
    }

    let secondary = ruleClasses.filter((c) => c !== classification);
    if (input.rating >= 4 && CLASSIFICATION_INFO[classification].eligibility !== "not_eligible") {
      secondary = [classification, ...secondary];
      reasons = [`A positive review (${input.rating} stars): the business would not dispute it.`, ...reasons.map((r) => `Matched: ${r}`)];
      classification = "no_identifiable_violation";
      confidence = "medium";
    }

    const info = CLASSIFICATION_INFO[classification];
    return reviewAssessmentSchema.parse({
      review_id: input.review_id,
      classification,
      secondary_classifications: secondary.slice(0, 5),
      sentiment,
      complaint_category: category,
      potential_violation: info.eligibility === "potentially_eligible",
      eligibility: info.eligibility,
      evidence_availability: info.evidence,
      evidence,
      confidence,
      required_verification: info.verification,
      review_age_days: Math.min(ageDays, 36_500),
      reasons: reasons.slice(0, 10).map((r) => r.slice(0, 200)),
    });
  },
};
