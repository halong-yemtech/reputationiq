import { escapeHtml, renderTemplate, type TemplateValues } from "./template";
import { SAMPLE_VARIABLES, type TemplateVariable } from "./variables";

/**
 * Builds the outbound email from what email_send_begin returned: renders the
 * approved template (or the staff reply), puts the logo at the top of the HTML
 * part, adds the sender identification and unsubscribe footer to commercial
 * messages (Spam Act), and the threading and List-Unsubscribe headers (RFC 8058).
 */
export interface SendContext {
  message: {
    id: string;
    kind: "campaign" | "reply" | "test";
    organisation_id: string;
    contact_id: string | null;
    to_address: string;
    to_name: string | null;
    staff_body: string | null;
    conversation_subject: string | null;
    is_synthetic: boolean;
    /** Outreach phase 1: delivered to the organisation's test inbox (to_address), not the prospect. */
    is_test?: boolean;
    /** The prospect's address a test message stands in for. */
    intended_to_address?: string | null;
  };
  identity: {
    id: string;
    provider_key: string;
    from_name: string;
    from_address: string;
    reply_domain: string;
    company_name: string;
    company_abn: string | null;
    postal_address: string;
    track_opens?: boolean;
    track_clicks?: boolean;
  };
  reply_token: string | null;
  template: {
    version_id: string;
    subject: string;
    text_body: string;
    html_body: string | null;
    variables: { name: string; required: boolean }[];
    is_commercial: boolean;
  } | null;
  variables: Record<string, string | null>;
  is_commercial: boolean;
}

export interface UnsubscribeLinks {
  /** The page a person opens. */
  url: string;
  /** RFC 8058 one-click endpoint for List-Unsubscribe-Post. */
  oneClickUrl: string;
}

export type ComposeResult =
  | {
      ok: true;
      subject: string;
      text: string;
      html: string | null;
      headers: Record<string, string>;
      messageIdHeader: string;
      replyTo: string | null;
    }
  | { ok: false; reason: "render_failed" | "unsubscribe_unavailable"; detail: string };

function footerText(ctx: SendContext, unsubscribeUrl: string): string {
  const id = ctx.identity;
  return [
    "",
    "--",
    `${id.company_name}${id.company_abn ? ` (ABN ${id.company_abn})` : ""}`,
    id.postal_address,
    `Email: ${id.from_address}`,
    `To stop receiving emails from us: ${unsubscribeUrl}`,
  ].join("\n");
}

function footerHtml(ctx: SendContext, unsubscribeUrl: string): string {
  const id = ctx.identity;
  return [
    '<hr style="border:none;border-top:1px solid #e2e8f0;margin:24px 0 12px" />',
    '<p style="font-size:12px;color:#64748b;line-height:1.5">',
    `${escapeHtml(id.company_name)}${id.company_abn ? ` (ABN ${escapeHtml(id.company_abn)})` : ""}<br />`,
    `${escapeHtml(id.postal_address)}<br />`,
    `Email: ${escapeHtml(id.from_address)}<br />`,
    `<a href="${escapeHtml(unsubscribeUrl)}">Unsubscribe</a> to stop receiving emails from us.`,
    "</p>",
  ].join("");
}

/** Display size of public/brand/email-logo.png (the file is drawn at twice this). */
export const EMAIL_LOGO = { path: "/brand/email-logo.png", width: 190, height: 52 } as const;

/**
 * The logo block at the top of an HTML email. The image is a static, hosted
 * PNG (mail clients block SVG and inline data images) on a white tile, so the
 * navy wordmark stays legible in dark mode. Same URL for every message: it
 * carries nothing that identifies the recipient.
 */
function logoHeaderHtml(logoUrl: string): string {
  return [
    '<div style="margin:0 0 24px">',
    `<img src="${escapeHtml(logoUrl)}" width="${EMAIL_LOGO.width}" height="${EMAIL_LOGO.height}" alt="ReputationIQ"`,
    ` style="display:block;border:0;outline:none;text-decoration:none;width:${EMAIL_LOGO.width}px;height:${EMAIL_LOGO.height}px" />`,
    "</div>",
  ].join("");
}

/** Inserts the logo block straight after the opening body tag, or at the start of a fragment. */
function withLogoHeader(html: string, logoUrl: string): string {
  const header = logoHeaderHtml(logoUrl);
  const body = /<body\b[^>]*>/i.exec(html);
  if (!body) return `${header}${html}`;
  const at = body.index + body[0].length;
  return `${html.slice(0, at)}${header}${html.slice(at)}`;
}

const WEB_LINK = /https?:\/\/[^\s<>"]*[^\s<>".,;:!?)\]]/g;

/** Escapes text for HTML and makes web links clickable. */
function linkify(raw: string): string {
  let out = "";
  let last = 0;
  for (const match of raw.matchAll(WEB_LINK)) {
    const url = escapeHtml(match[0]);
    out += `${escapeHtml(raw.slice(last, match.index))}<a href="${url}">${url}</a>`;
    last = match.index + match[0].length;
  }
  return out + escapeHtml(raw.slice(last));
}

/**
 * A plain HTML copy of a rendered text body, so a text-only template can carry
 * the logo: the same words, escaped, with paragraphs and line breaks kept.
 */
function textToHtml(text: string): string {
  const paragraphs = text
    .trim()
    .split(/\n[ \t]*\n/)
    .map((p) => `<p style="margin:0 0 16px">${linkify(p.trim()).replaceAll("\n", "<br />")}</p>`);
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.6;color:#1e293b">${paragraphs.join("")}</div>`;
}

/**
 * `logoUrl` is the absolute URL of the hosted logo, or null to send without
 * one. HTML parts get the logo at the top. A non-commercial message from a
 * text-only template (invoices, reminders) also gets an HTML copy of its text
 * so the logo can show; commercial messages and staff replies are sent as
 * written. The plain-text part never changes.
 */
export function composeEmail(ctx: SendContext, links: UnsubscribeLinks | null, logoUrl: string | null = null): ComposeResult {
  const domain = ctx.identity.from_address.split("@")[1] ?? ctx.identity.reply_domain;
  const messageIdHeader = `<${ctx.message.id}@${domain}>`;
  const replyTo = ctx.reply_token ? `reply+${ctx.reply_token}@${ctx.identity.reply_domain}` : null;
  const isTest = ctx.message.kind === "test";
  const commercial = ctx.is_commercial;

  // A test send goes only to the test inbox. Without a contact (a test order) there is
  // nothing to unsubscribe, so it may go without a link; real recipients always need one.
  const testInboxOnly = ctx.message.is_test === true && !ctx.message.contact_id;
  if (commercial && !links && !isTest && !testInboxOnly) {
    return {
      ok: false,
      reason: "unsubscribe_unavailable",
      detail: "Unsubscribe links are not configured (UNSUBSCRIBE_TOKEN_SECRET and APP_BASE_URL). Commercial email cannot be sent without one.",
    };
  }
  const unsubscribeUrl = links?.url ?? "[unsubscribe link appears here]";

  let subject: string;
  let text: string;
  let html: string | null;
  let fromTemplate = false;
  // Staff replies use their text; invoices and reminders are replies rendered from an approved template.
  if (ctx.message.kind === "reply" && (ctx.message.staff_body || !ctx.template)) {
    const base = ctx.message.conversation_subject ?? "Your message";
    subject = /^re:/i.test(base) ? base : `Re: ${base}`;
    text = ctx.message.staff_body ?? "";
    html = null;
  } else {
    if (!ctx.template) return { ok: false, reason: "render_failed", detail: "The message has no template." };
    const values: TemplateValues = { ...ctx.variables, unsubscribe_url: unsubscribeUrl };
    // Test sends show sample values where real ones are missing, and are labelled.
    if (isTest) {
      for (const [k, v] of Object.entries(SAMPLE_VARIABLES)) {
        const key = k as TemplateVariable;
        if (!values[key]) values[key] = v;
      }
    }
    const rendered = renderTemplate(ctx.template, values);
    if (!rendered.ok) return { ok: false, reason: "render_failed", detail: rendered.error };
    subject = isTest ? `[Test] ${rendered.subject}` : rendered.subject;
    text = rendered.text;
    html = rendered.html;
    fromTemplate = true;
  }

  if (logoUrl) {
    if (!html && fromTemplate && !commercial) html = textToHtml(text);
    if (html) html = withLogoHeader(html, logoUrl);
  }
  if (commercial) {
    text = `${text.trimEnd()}\n${footerText(ctx, unsubscribeUrl)}`;
    if (html) html = /<\/body>/i.test(html) ? html.replace(/<\/body>/i, `${footerHtml(ctx, unsubscribeUrl)}</body>`) : `${html}${footerHtml(ctx, unsubscribeUrl)}`;
  }
  // Test-inbox mail is labelled, so it is never mistaken for a prospect's thread.
  if (ctx.message.is_test && !subject.includes("[Test]")) subject = `[Test] ${subject}`;
  if (ctx.message.is_synthetic) subject = subject.startsWith("[Synthetic]") ? subject : `[Synthetic] ${subject}`;

  const headers: Record<string, string> = { "Message-ID": messageIdHeader };
  if (replyTo) headers["Reply-To"] = replyTo;
  if (commercial && links) {
    headers["List-Unsubscribe"] = `<${links.oneClickUrl}>, <${links.url}>`;
    headers["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click";
  }
  return { ok: true, subject: subject.slice(0, 300), text, html, headers, messageIdHeader, replyTo };
}
