import { z } from "zod";

/**
 * The letter of authorisation a business grants with a website order: the
 * snapshot it is made from (built by private.order_authorisation_snapshot) and
 * the text it says. Rendering lives in ./authorisation-pdf.tsx (server only).
 *
 * The wording follows what the customer agreed to at checkout (the website's
 * printable authorisation), without the price: this document is for Google.
 * The website's checkout preview says the same words (reputationiq-website
 * src/lib/authorisation-letter.ts): change both together.
 *
 * Modes: "letter" is the stored document; "preview" is the letter before it
 * is granted (public.preview_order_authorisation: no order number, time or IP
 * address yet, details the visitor has not typed shown as placeholders);
 * "sample" is made-up order details with our company details, for an owner.
 */

const text = z.string();
const maybe = z.string().nullable();

export const AUTHORISATION_MODES = ["letter", "preview", "sample"] as const;
export type AuthorisationMode = (typeof AUTHORISATION_MODES)[number];

export const authorisationSnapshotSchema = z.object({
  template_version: z.literal(1),
  // Absent on stored letters (the snapshot is compared exactly with the order's).
  mode: z.enum(AUTHORISATION_MODES).default("letter"),
  timezone: z.string().min(1),
  order: z.object({
    id: z.uuid().nullable(),
    label: maybe,
    item_count: z.number().int().min(1),
    is_test: z.boolean(),
    granted_at: maybe,
    signer_name: maybe,
    signer_email: maybe,
    signer_role: maybe,
    client_ip: maybe,
  }),
  principal: z.object({
    business_name: text,
    billing_name: maybe,
    abn: maybe,
    address_line1: maybe,
    address_line2: maybe,
    google_place_id: maybe,
  }),
  agent: z.object({
    brand_name: text,
    legal_name: maybe,
    abn: maybe,
    address: maybe,
    email: maybe,
    phone: maybe,
    website: maybe,
  }),
  items: z
    .array(
      z.object({
        position: z.number().int().min(1),
        author: maybe,
        rating: z.number().int().min(1).max(5),
        published_at: text,
        review_id: text,
      }),
    )
    .min(1),
});
export type AuthorisationSnapshot = z.infer<typeof authorisationSnapshotSchema>;
export type AuthorisationAgent = AuthorisationSnapshot["agent"];

/*
 * Characters the embedded font (Noto Sans) draws: Latin with its extensions
 * (Vietnamese included), Greek, Cyrillic, punctuation and currency signs.
 * Anything else (emoji, CJK, ...) would print as empty boxes, so it is left out.
 */
const UNSUPPORTED = /[^\t\n\u0020-\u007E\u00A0-\u036F\u0370-\u03FF\u0400-\u052F\u1E00-\u1EFF\u2000-\u206F\u20A0-\u20C0\u2100-\u214F]/gu;

/** Text as the PDF can print it: unsupported characters dropped, spaces collapsed. */
export function printable(value: string | null | undefined): string {
  return (value ?? "").replace(UNSUPPORTED, "").replace(/\s+/g, " ").trim();
}

export function formatAbn(abn: string | null | undefined): string | null {
  const digits = (abn ?? "").replace(/\D/g, "");
  return digits.length === 11 ? `${digits.slice(0, 2)} ${digits.slice(2, 5)} ${digits.slice(5, 8)} ${digits.slice(8)}` : abn || null;
}

/** 18 December 2026, in the company's time zone. */
export function formatDay(iso: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-AU", { timeZone, day: "numeric", month: "long", year: "numeric" }).format(new Date(iso));
}

/** 18 December 2026 at 2:05 pm AEDT, in the company's time zone. */
export function formatMoment(iso: string, timeZone: string): string {
  const d = new Date(iso);
  const day = formatDay(iso, timeZone);
  const time = new Intl.DateTimeFormat("en-AU", { timeZone, hour: "numeric", minute: "2-digit", hour12: true, timeZoneName: "short" })
    .format(d)
    .replace(/\s?(am|pm)/i, (m) => ` ${m.trim().toLowerCase()}`);
  return `${day} at ${time}`;
}

export function googleProfileUrl(placeId: string | null): string | null {
  return placeId ? `https://www.google.com/maps/place/?q=place_id:${encodeURIComponent(placeId)}` : null;
}

export function authorisationFileName(snapshot: AuthorisationSnapshot): string {
  const label = (snapshot.order.label ?? "").replace(/[^A-Za-z0-9-]/g, "");
  return snapshot.mode === "letter" && label ? `authorisation-${label}.pdf` : `authorisation-${snapshot.mode}.pdf`;
}

/** The parties and sentences of the letter, ready to lay out. */
export function authorisationText(s: AuthorisationSnapshot) {
  const tz = s.timezone;
  const preview = s.mode === "preview";
  const business = printable(s.principal.business_name) || "the business";
  const signer = printable(s.order.signer_name) || (preview ? "[your name]" : "the person who placed the order");
  const email = printable(s.order.signer_email) || (preview ? "[your email]" : "email not recorded");
  const agent = printable(s.agent.legal_name) || printable(s.agent.brand_name);
  const count = s.items.length;
  const reviews = count === 1 ? "the Google review" : `the ${count} Google reviews`;
  const role = printable(s.order.signer_role);
  const billingName = printable(s.principal.billing_name);
  const label = s.order.label ?? "Given when you order";

  return {
    title: "Letter of authorisation",
    subtitle: "to report Google reviews on the business's behalf",
    notice:
      s.mode === "preview"
        ? "Preview: the letter you grant by ticking the box at checkout. It is made, numbered and dated when you place the order."
        : s.mode === "sample"
          ? "Sample: a made-up business, person and reviews, to check our company details. Not an authorisation."
          : s.order.is_test
            ? "Test order: placed while the company was in simulation or from the test inbox. Not a valid authorisation."
            : null,
    label,
    grantedOn: s.order.granted_at ? formatDay(s.order.granted_at, tz) : "When you order",
    principal: {
      lines: [
        business,
        ...(billingName && billingName.toLowerCase() !== business.toLowerCase() ? [billingName] : []),
        printable(s.principal.address_line1),
        printable(s.principal.address_line2),
        ...(s.principal.abn ? [`ABN ${formatAbn(s.principal.abn)}`] : []),
      ].filter(Boolean),
      representedBy: `Represented by ${signer}${role ? `, ${role}` : ""}`,
    },
    agent: {
      lines: [
        printable(s.agent.brand_name),
        ...(s.agent.legal_name && printable(s.agent.legal_name) !== printable(s.agent.brand_name) ? [printable(s.agent.legal_name)] : []),
        printable(s.agent.address),
        ...(s.agent.abn ? [`ABN ${formatAbn(s.agent.abn)}`] : []),
      ].filter(Boolean),
    },
    profile: { business, url: googleProfileUrl(s.principal.google_place_id) },
    authorisation:
      `I, ${signer}, acting for ${business}, authorise ${agent} to report ${reviews} listed below to Google on the ` +
      `business's behalf, as ${count === 1 ? "a review that appears" : "reviews that appear"} to break Google's policies, ` +
      `to ask Google to review and remove ${count === 1 ? "it" : "them"}, and to correspond with Google about ${count === 1 ? "this report" : "these reports"}.`,
    representation: `I confirm that I am authorised to act for ${business}, for example as its owner or manager.`,
    scope: `This authorisation covers only ${count === 1 ? "the review" : `the ${count} reviews`} listed below.`,
    items: s.items.map((i) => ({
      position: i.position,
      author: printable(i.author) || "Google user",
      date: formatDay(i.published_at, tz),
      rating: i.rating,
      reviewId: printable(i.review_id),
    })),
    grantedTitle: preview ? "Authorisation to be granted" : "Authorisation granted",
    granted: preview
      ? `To be granted online by ${signer} (${email}), as the business's authorised representative, by ticking ` +
        `"I grant the authorisation and accept the Terms" when placing the order.`
      : `Granted online on ${s.order.granted_at ? formatMoment(s.order.granted_at, tz) : "the order date"} by ${signer} (${email}), ` +
        `as the business's authorised representative, by ticking "I grant the authorisation and accept the Terms" when placing order ${label}.`,
    record: preview
      ? "Record: the time stamp and IP address are recorded when the order is placed."
      : `Record: time stamp ${s.order.granted_at ?? "not recorded"} · IP address ${printable(s.order.client_ip) || "not recorded"}`,
    footer: {
      company: [printable(s.agent.brand_name), printable(s.agent.legal_name), printable(s.agent.address)].filter(
        (v, i, all) => v && all.indexOf(v) === i,
      ),
      registration: [s.agent.abn ? `ABN ${formatAbn(s.agent.abn)}` : ""].filter(Boolean),
      contact: [printable(s.agent.email), printable(s.agent.phone), printable(s.agent.website)].filter(Boolean),
    },
  };
}
export type AuthorisationText = ReturnType<typeof authorisationText>;

/** A sample letter for an owner: made-up order details with our company details as typed. */
export function sampleAuthorisationSnapshot(agent: AuthorisationAgent, timeZone: string, now = new Date()): AuthorisationSnapshot {
  const day = (daysAgo: number) => new Date(now.getTime() - daysAgo * 86_400_000).toISOString().replace(/\.\d{3}Z$/, "Z");
  return {
    template_version: 1,
    mode: "sample",
    timezone: timeZone,
    order: {
      id: null,
      label: "ORD0000-000",
      item_count: 3,
      is_test: false,
      granted_at: day(0),
      signer_name: "Alex Example",
      signer_email: "alex@example.com.au",
      signer_role: null,
      client_ip: "203.0.113.10",
    },
    principal: {
      business_name: "Example Café",
      billing_name: "Example Café Pty Ltd",
      abn: null,
      address_line1: "1 Example Street",
      address_line2: "Sydney NSW 2000",
      google_place_id: null,
    },
    agent,
    items: [
      { position: 1, author: "Sample reviewer A", rating: 1, published_at: day(12), review_id: "sample-review-1" },
      { position: 2, author: "Sample reviewer B", rating: 2, published_at: day(40), review_id: "sample-review-2" },
      { position: 3, author: "Sample reviewer C", rating: 1, published_at: day(95), review_id: "sample-review-3" },
    ],
  };
}
