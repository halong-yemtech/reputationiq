import { escapeHtml, renderTemplate, type TemplateValues } from "./template";
import { SAMPLE_VARIABLES, type TemplateVariable } from "./variables";

/**
 * Builds the outbound email from what email_send_begin returned: renders the
 * approved template (or the staff reply), adds the sender identification and
 * unsubscribe footer to commercial messages (Spam Act), and the threading and
 * List-Unsubscribe headers (RFC 8058).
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

export function composeEmail(ctx: SendContext, links: UnsubscribeLinks | null): ComposeResult {
  const domain = ctx.identity.from_address.split("@")[1] ?? ctx.identity.reply_domain;
  const messageIdHeader = `<${ctx.message.id}@${domain}>`;
  const replyTo = ctx.reply_token ? `reply+${ctx.reply_token}@${ctx.identity.reply_domain}` : null;
  const isTest = ctx.message.kind === "test";
  const commercial = ctx.is_commercial;

  if (commercial && !links && !isTest) {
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
  }

  if (commercial) {
    text = `${text.trimEnd()}\n${footerText(ctx, unsubscribeUrl)}`;
    if (html) html = /<\/body>/i.test(html) ? html.replace(/<\/body>/i, `${footerHtml(ctx, unsubscribeUrl)}</body>`) : `${html}${footerHtml(ctx, unsubscribeUrl)}`;
  }
  if (ctx.message.is_synthetic) subject = subject.startsWith("[Synthetic]") ? subject : `[Synthetic] ${subject}`;

  const headers: Record<string, string> = { "Message-ID": messageIdHeader };
  if (replyTo) headers["Reply-To"] = replyTo;
  if (commercial && links) {
    headers["List-Unsubscribe"] = `<${links.oneClickUrl}>, <${links.url}>`;
    headers["List-Unsubscribe-Post"] = "List-Unsubscribe=One-Click";
  }
  return { ok: true, subject: subject.slice(0, 300), text, html, headers, messageIdHeader, replyTo };
}
