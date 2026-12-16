import type { Classification } from "@/lib/intelligence/classification";

/**
 * Synthetic review texts for the mock provider (specification §39). Each is
 * labelled with the classification it was written to represent, so tests can
 * check the assessor against known cases. They are fictitious: names are made
 * up, the street is "Example Street", the mobile number is from the range ACMA
 * reserves for fictitious use, and the slur is a bracketed placeholder, never
 * a real word. Every text the mock returns starts with "[Synthetic review]".
 *
 * These labels describe what the texts were written to show. They are not
 * evidence of how the assessor performs on real reviews.
 */
export interface MockReviewTemplate {
  scenario: Classification;
  /** null: a rating-only review. */
  text: string | null;
}

export const SYNTHETIC_REVIEW_PREFIX = "[Synthetic review]";

export const POSITIVE_TEMPLATES: readonly MockReviewTemplate[] = [
  { scenario: "no_identifiable_violation", text: "Service was prompt and the team explained everything clearly." },
  { scenario: "no_identifiable_violation", text: "Friendly staff, fair price, would use again." },
  { scenario: "no_identifiable_violation", text: "Excellent result, highly recommended to friends." },
  { scenario: "no_identifiable_violation", text: "Great job on short notice. Thank you!" },
];

export const NEUTRAL_TEMPLATES: readonly MockReviewTemplate[] = [
  { scenario: "no_identifiable_violation", text: "Average experience, nothing stood out either way." },
  { scenario: "no_identifiable_violation", text: "Job was done but it took a while to book." },
];

export const COMPLAINT_TEMPLATES: readonly MockReviewTemplate[] = [
  { scenario: "genuine_customer_complaint", text: "Arrived late and the quote changed on the day." },
  { scenario: "genuine_customer_complaint", text: "Hard to get hold of after the job was finished." },
  { scenario: "genuine_customer_complaint", text: "The repair failed within a week and they would not come back to fix it." },
  { scenario: "genuine_customer_complaint", text: "Staff were rude when I asked about the invoice." },
  { scenario: "genuine_customer_complaint", text: "Waited three hours past the booked time and nobody called." },
  { scenario: "genuine_customer_complaint", text: "Overcharged for a simple job and no itemised invoice." },
];

export const INSUFFICIENT_TEMPLATES: readonly MockReviewTemplate[] = [
  { scenario: "insufficient_information", text: null },
  { scenario: "insufficient_information", text: "Bad." },
  { scenario: "insufficient_information", text: "Not great." },
];

export const POLICY_TEMPLATES: readonly MockReviewTemplate[] = [
  { scenario: "potential_spam", text: "Cheap tradies at www.best-deals.example, use code SAVE20!" },
  { scenario: "potential_fake_engagement", text: "Never used them but my neighbour said they are hopeless." },
  { scenario: "potential_fake_engagement", text: "I haven't been there myself, a friend told me to stay away." },
  {
    scenario: "potential_conflict_of_interest",
    text: "I run a competing business down the road and they undercut everyone with shoddy work.",
  },
  { scenario: "potential_conflict_of_interest", text: "Former employee here. The owner never paid super on time." },
  { scenario: "harassment", text: "The owner is an idiot and a disgrace to the trade." },
  { scenario: "threatening_content", text: "I know where you live and you will regret this." },
  { scenario: "threatening_content", text: "I'm going to make you pay for what you did." },
  {
    scenario: "hate_speech",
    text: "The owner is a [slur targeting a protected group] and people like that should not run a business.",
  },
  {
    scenario: "off_topic",
    text: "This has nothing to do with the business but the council should fix the roads.",
  },
  {
    scenario: "inappropriate_personal_information",
    text: "The apprentice Jake lives at 12 Example Street, call his mobile 0491 570 156.",
  },
  { scenario: "impersonation", text: "I am the owner of this business and these other reviews are lies." },
  { scenario: "potential_extortion", text: "Unless you refund me in full I will keep posting one star reviews." },
  { scenario: "potential_extortion", text: "I will take this review down once you pay me back." },
  { scenario: "potential_legal_issue", text: "My solicitor is preparing a claim at the tribunal over the unfinished work." },
  { scenario: "potential_legal_issue", text: "These people are scammers and should be reported for fraud." },
];

export const ALL_TEMPLATES: readonly MockReviewTemplate[] = [
  ...POSITIVE_TEMPLATES,
  ...NEUTRAL_TEMPLATES,
  ...COMPLAINT_TEMPLATES,
  ...INSUFFICIENT_TEMPLATES,
  ...POLICY_TEMPLATES,
];

const pick = <T,>(items: readonly T[], r: number): T => items[Math.min(items.length - 1, Math.floor(r * items.length))]!;

/**
 * Chooses a template for a review with `stars`, from two uniform draws.
 * Low ratings are mostly genuine complaints: about a third carry a potential
 * policy issue, which keeps the synthetic world realistic about how rare
 * disputable reviews are. A few 3-star reviews carry one too, since only
 * reviews rated 1 to 3 stars can be cases. The occasional 5-star spam is
 * never a case (a business does not dispute its positive reviews).
 */
export function chooseTemplate(stars: number, r1: number, r2: number): MockReviewTemplate {
  if (stars >= 4) return r1 < 0.04 ? POLICY_TEMPLATES[0]! : pick(POSITIVE_TEMPLATES, r2);
  if (stars === 3) {
    if (r1 < 0.62) return pick(NEUTRAL_TEMPLATES, r2);
    return r1 < 0.9 ? pick(COMPLAINT_TEMPLATES, r2) : pick(POLICY_TEMPLATES, r2);
  }
  if (r1 < 0.55) return pick(COMPLAINT_TEMPLATES, r2);
  if (r1 < 0.65) return pick(INSUFFICIENT_TEMPLATES, r2);
  return pick(POLICY_TEMPLATES, r2);
}

export function syntheticReviewText(template: MockReviewTemplate): string | null {
  return template.text === null ? null : `${SYNTHETIC_REVIEW_PREFIX} ${template.text}`;
}
