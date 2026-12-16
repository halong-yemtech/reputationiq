/**
 * Deliverability check for an email template version: the content signals
 * that push one-to-one business email into spam folders. Advisory: it scores
 * the copy and explains each finding; approval stays a person's decision.
 * Runs in the browser on the version being edited and on the server for
 * lists.
 */
export type FindingSeverity = "high" | "medium" | "low";

export interface DeliverabilityFinding {
  id: string;
  severity: FindingSeverity;
  title: string;
  detail: string;
}

export interface DeliverabilityReport {
  /** 0 to 100; 85 and above reads well. */
  score: number;
  grade: "good" | "fair" | "poor";
  findings: DeliverabilityFinding[];
  stats: { subjectLength: number; words: number; links: number; images: number; htmlBytes: number };
}

export interface TemplateForCheck {
  subject: string;
  text_body: string;
  html_body?: string | null;
  /** First-contact categories are held to the strictest standard. */
  category?: string | null;
}

const WEIGHT: Record<FindingSeverity, number> = { high: 25, medium: 10, low: 4 };

/** Phrases filters and readers associate with bulk promotion. Matched as whole words. */
const SPAM_PHRASES = [
  "act now",
  "apply now",
  "as seen on",
  "best price",
  "buy now",
  "cash",
  "click here",
  "click below",
  "congratulations",
  "dear friend",
  "double your",
  "earn money",
  "exclusive deal",
  "extra income",
  "free",
  "guarantee",
  "guaranteed",
  "incredible deal",
  "limited time",
  "lowest price",
  "no cost",
  "no obligation",
  "once in a lifetime",
  "order now",
  "risk-free",
  "risk free",
  "special promotion",
  "this is not spam",
  "urgent",
  "winner",
  "you have been selected",
  "100%",
  "act immediately",
];

const SHORTENERS = /\b(bit\.ly|tinyurl\.com|t\.co|goo\.gl|ow\.ly|is\.gd|buff\.ly|rebrand\.ly|cutt\.ly|shorturl\.at|tiny\.cc)\//i;
const FIRST_CONTACT = new Set(["initial_outreach", "follow_up"]);

const escapeRe = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function visibleText(html: string): string {
  return html
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&[a-z]+;/gi, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function phrasesIn(text: string): string[] {
  const lower = text.toLowerCase();
  return SPAM_PHRASES.filter((p) =>
    p.endsWith("%") ? lower.includes(p) : new RegExp(`(^|[^a-z0-9])${escapeRe(p)}([^a-z0-9]|$)`, "i").test(lower),
  );
}

/**
 * Distinct link targets across the text and HTML parts. The same link in both
 * parts (the usual case) counts once: the HTML target is taken from inside the
 * href, entities are decoded, and case, trailing punctuation and a trailing
 * slash are ignored.
 */
function distinctLinks(text: string, html: string | null): number {
  const fromText = text.match(/https?:\/\/[^\s<>"']+/gi) ?? [];
  const fromHtml = [...(html ?? "").matchAll(/href\s*=\s*["']?(https?:\/\/[^"'\s>]+)/gi)].map((m) => m[1]!.replace(/&amp;/gi, "&"));
  const key = (url: string) =>
    url
      .replace(/[.,;:!?)\]]+$/, "")
      .replace(/\/+$/, "")
      .toLowerCase();
  return new Set([...fromText, ...fromHtml].map(key)).size;
}

/** Words of 4+ letters written in capitals, ignoring {{variables}}. */
function shoutedWords(text: string): string[] {
  return (text.replace(/\{\{[^}]*\}\}/g, " ").match(/\b[A-Z]{4,}\b/g) ?? []).filter((w) => !["ABN", "GST", "AUD", "NSW", "QLD"].includes(w));
}

export function assessTemplate(t: TemplateForCheck): DeliverabilityReport {
  const findings: DeliverabilityFinding[] = [];
  const add = (id: string, severity: FindingSeverity, title: string, detail: string) => findings.push({ id, severity, title, detail });
  const firstContact = FIRST_CONTACT.has(t.category ?? "");
  const subject = t.subject.trim();
  const html = t.html_body?.trim() ? t.html_body : null;
  const bodyText = [t.text_body, html ? visibleText(html) : ""].join(" ");
  const words = t.text_body.split(/\s+/).filter(Boolean).length;
  const links = distinctLinks(t.text_body, html);
  const images = ((html ?? "").match(/<img\b/gi) ?? []).length;
  const htmlBytes = html ? new TextEncoder().encode(html).length : 0;

  // Subject line.
  if (subject.length === 0) add("subject_empty", "high", "No subject", "Mail without a subject is very likely to be filtered.");
  else if (subject.length > 70) add("subject_long", "medium", "Long subject", `${subject.length} characters; mobile clients cut it near 40 and 70 is a sensible limit.`);
  else if (subject.length < 6) add("subject_short", "low", "Very short subject", "A subject of a few characters looks automated. Say what the email is about.");
  if (/^\s*(re|fwd?|fw)\s*:/i.test(subject) && firstContact) {
    add("subject_fake_reply", "high", "Subject pretends to be a reply", "\"Re:\" or \"Fwd:\" on a first email misleads the reader and breaches the Spam Act's rule against misleading subjects.");
  }
  if ((subject.match(/!/g) ?? []).length > 0) add("subject_exclaim", (subject.match(/!/g) ?? []).length > 1 ? "medium" : "low", "Exclamation mark in the subject", "Business email rarely needs one; filters weigh it.");
  if (shoutedWords(subject).length > 0) add("subject_caps", "medium", "Capitals in the subject", `Words in capitals (${shoutedWords(subject).slice(0, 3).join(", ")}) read as shouting and as promotion.`);
  const subjectPhrases = phrasesIn(subject);
  if (subjectPhrases.length > 0) add("subject_phrases", "medium", "Promotional words in the subject", `Remove: ${subjectPhrases.slice(0, 4).map((p) => `"${p}"`).join(", ")}.`);
  if (/\$\s?\d|\d+\s?%/.test(subject)) add("subject_money", "low", "Price or percentage in the subject", "Lead with the reader's problem, not a number.");

  // Body.
  const bodyPhrases = phrasesIn(bodyText).filter((p) => !subjectPhrases.includes(p));
  if (bodyPhrases.length >= 3) add("body_phrases", "medium", "Several promotional phrases", `Rephrase: ${bodyPhrases.slice(0, 5).map((p) => `"${p}"`).join(", ")}.`);
  else if (bodyPhrases.length > 0) add("body_phrases", "low", "Promotional phrasing", `Consider rewording: ${bodyPhrases.map((p) => `"${p}"`).join(", ")}.`);
  const shouted = shoutedWords(bodyText);
  if (shouted.length >= 3) add("body_caps", "medium", "Words in capitals", `${shouted.length} words in capitals (${shouted.slice(0, 3).join(", ")}).`);
  if ((bodyText.match(/!/g) ?? []).length >= 3) add("body_exclaim", "low", "Many exclamation marks", "Keep the tone of a letter from one business to another.");
  if (/\${2,}|€{2,}/.test(bodyText)) add("body_money", "medium", "Repeated currency symbols", "\"$$$\" is a classic spam signal.");
  if (words > 350) add("body_long", "medium", "Long email", `${words} words. A first email of 50 to 150 words gets more replies and fewer filters.`);
  else if (firstContact && words > 200) add("body_long", "low", "Long first email", `${words} words. Aim for 50 to 150 on first contact.`);
  if (words < 20) add("body_short", "low", "Very little text", "A few words with a link looks like phishing to filters.");

  // Links and images.
  if (SHORTENERS.test(bodyText) || SHORTENERS.test(html ?? "")) add("link_shortener", "high", "Link shortener", "Shortened links hide the destination and are blocked by many filters. Use full links on your own domain.");
  if (/https?:\/\/\d{1,3}(\.\d{1,3}){3}/.test(bodyText + (html ?? ""))) add("link_ip", "high", "Link to an IP address", "Links must use a domain name.");
  if (links > 3) add("links_many", "medium", "Many links", `${links} links. Keep business email to one or two.`);
  else if (firstContact && links > 1) add("links_first", "low", "More than one link on first contact", "One link (or none) is best until the reader replies.");
  if (images > 0 && words < 60) add("images_heavy", "high", "Images with little text", "Image-heavy email with little text is filtered as promotion. The logo is added automatically; avoid other images.");
  else if (images > 1) add("images", "low", "Images in the body", "Each image adds weight and is often blocked; the logo is already added.");
  if (htmlBytes > 100_000) add("html_size", "medium", "Large HTML", `${Math.round(htmlBytes / 1000)} KB. Gmail clips messages over about 100 KB, hiding the unsubscribe footer.`);
  if (html && /<(form|script|iframe|object|embed)\b/i.test(html)) add("html_active", "high", "Active content in HTML", "Forms, scripts and frames are blocked and mark the email as dangerous.");

  // Personalisation.
  if (!/\{\{\s*(business_name|contact_name)\s*\}\}/.test(`${subject} ${t.text_body}`)) {
    add("personal", firstContact ? "medium" : "low", "Not personalised", "Use {{business_name}} or {{contact_name}}; identical bodies sent to many recipients look like bulk mail.");
  }

  const score = Math.max(0, 100 - findings.reduce((s, f) => s + WEIGHT[f.severity], 0));
  const order: Record<FindingSeverity, number> = { high: 0, medium: 1, low: 2 };
  findings.sort((a, b) => order[a.severity] - order[b.severity]);
  return {
    score,
    grade: score >= 85 ? "good" : score >= 60 ? "fair" : "poor",
    findings,
    stats: { subjectLength: subject.length, words, links, images, htmlBytes },
  };
}
