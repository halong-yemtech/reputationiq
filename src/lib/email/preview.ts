import { composeEmail, type SendContext } from "./compose";
import { renderTemplate, type TemplateContent, type TemplateValues } from "./template";
import { SAMPLE_VARIABLES, TEMPLATE_VARIABLES, isTemplateVariable, type TemplateVariable } from "./variables";

/**
 * Email preview (EMAIL_ENGINE.md §2.5): the message exactly as `composeEmail`
 * would build it for sending (logo, sender identification footer, unsubscribe
 * link, threading headers), from sample values or a business's real values.
 * Pure and client-safe; it never sends anything or creates a real unsubscribe
 * token. Where a required value is missing the message would be blocked, so
 * the preview shows a labelled placeholder and lists what is missing.
 */

export interface PreviewIdentity {
  from_name: string;
  from_address: string;
  reply_domain: string;
  company_name: string;
  company_abn: string | null;
  postal_address: string;
}

export interface PreviewRecipient {
  address: string;
  name: string | null;
}

export interface EmailPreviewInput {
  kind: "campaign" | "reply" | "test";
  /** The template version; null for a staff reply. */
  content: TemplateContent | null;
  staffBody?: string | null;
  conversationSubject?: string | null;
  isCommercial: boolean;
  values: Partial<Record<TemplateVariable, string | null>>;
  identity: PreviewIdentity;
  recipient: PreviewRecipient;
  isSynthetic: boolean;
  /** Campaign mail carries a per-conversation reply address; its token is not shown. */
  hasReplyAddress: boolean;
  logoUrl: string | null;
  /** The app's public URL, for the placeholder unsubscribe link. */
  appBaseUrl: string | null;
}

export interface MissingValue {
  name: string;
  label: string;
  source: string;
}

export type EmailPreview =
  | {
      ok: true;
      subject: string;
      from: string;
      to: string;
      replyTo: string | null;
      headers: Record<string, string>;
      /** A complete HTML document for a sandboxed frame, or null for a text-only message. */
      document: string | null;
      text: string;
      missing: MissingValue[];
    }
  | { ok: false; error: string };

/** Shown where no sending identity exists yet. */
export const PLACEHOLDER_IDENTITY: PreviewIdentity = {
  from_name: "Your name",
  from_address: "you@your-domain.example",
  reply_domain: "reply.your-domain.example",
  company_name: "Your company Pty Ltd",
  company_abn: null,
  postal_address: "Your postal address",
};

export const SAMPLE_RECIPIENT: PreviewRecipient = { address: "pat@harbourside-plumbing.example", name: "Pat" };

/** Sample values, with the sender and company taken from the identity shown. */
export function sampleValues(identity: PreviewIdentity): Partial<Record<TemplateVariable, string>> {
  return { ...SAMPLE_VARIABLES, company_name: identity.company_name, sender_name: identity.from_name };
}

function mailbox(name: string | null, address: string): string {
  return name ? `${name} <${address}>` : address;
}

function placeholderFor(name: TemplateVariable): string {
  return `[${TEMPLATE_VARIABLES[name].label.toLowerCase()} missing]`;
}

const FRAME_STYLE = [
  "html{background:#ffffff}",
  "body{margin:0;padding:24px;background:#ffffff;color:#1e293b;font-family:Arial,Helvetica,sans-serif;overflow-wrap:anywhere}",
  "img{max-width:100%;height:auto}",
  "@media (max-width:480px){body{padding:16px}}",
].join("");

/**
 * Wraps the composed HTML part in a document for an iframe. Links open in a
 * new tab (the frame itself never navigates); the frame runs no scripts.
 */
export function previewDocument(html: string): string {
  const head = `<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><base target="_blank"><style>${FRAME_STYLE}</style>`;
  if (/<head\b[^>]*>/i.test(html)) return html.replace(/<head\b[^>]*>/i, (m) => `${m}${head}`);
  if (/<html\b[^>]*>/i.test(html)) return html.replace(/<html\b[^>]*>/i, (m) => `${m}<head>${head}</head>`);
  if (/<body\b/i.test(html)) return `<!doctype html><html><head>${head}</head>${html}</html>`;
  return `<!doctype html><html><head>${head}</head><body>${html}</body></html>`;
}

export function buildEmailPreview(input: EmailPreviewInput): EmailPreview {
  const values: TemplateValues = { ...input.values };
  const missing: MissingValue[] = [];

  // Test sends fill gaps with labelled samples (composeEmail), so nothing is missing there.
  if (input.content && input.kind !== "test" && !(input.kind === "reply" && input.staffBody)) {
    const first = renderTemplate(input.content, { ...values, unsubscribe_url: "x" });
    if (!first.ok) {
      if (first.missing.length === 0) return { ok: false, error: first.error };
      for (const name of first.missing) {
        if (!isTemplateVariable(name)) continue;
        missing.push({ name, label: TEMPLATE_VARIABLES[name].label, source: TEMPLATE_VARIABLES[name].source });
        values[name] = placeholderFor(name);
      }
    }
  }

  const base = input.appBaseUrl?.replace(/\/+$/, "") || "https://crm.example";
  const ctx: SendContext = {
    message: {
      id: "preview",
      kind: input.kind,
      organisation_id: "preview",
      contact_id: null,
      to_address: input.recipient.address,
      to_name: input.recipient.name,
      staff_body: input.staffBody ?? null,
      conversation_subject: input.conversationSubject ?? null,
      is_synthetic: input.isSynthetic,
    },
    identity: { id: "preview", provider_key: "preview", ...input.identity },
    reply_token: input.hasReplyAddress ? "…" : null,
    template: input.content
      ? { version_id: "preview", ...input.content, variables: [...input.content.variables], is_commercial: input.isCommercial }
      : null,
    variables: values,
    is_commercial: input.isCommercial,
  };
  const composed = composeEmail(
    ctx,
    // A placeholder: real links carry a signed, per-recipient token made at send time.
    { url: `${base}/u/preview`, oneClickUrl: `${base}/api/unsubscribe?token=preview` },
    input.logoUrl,
  );
  if (!composed.ok) return { ok: false, error: composed.detail };

  const headers: Record<string, string> = {
    From: mailbox(input.identity.from_name, input.identity.from_address),
    To: mailbox(input.recipient.name, input.recipient.address),
    Subject: composed.subject,
    ...composed.headers,
  };
  return {
    ok: true,
    subject: composed.subject,
    from: headers.From!,
    to: headers.To!,
    replyTo: composed.replyTo,
    headers,
    document: composed.html ? previewDocument(composed.html) : null,
    text: composed.text,
    missing,
  };
}
