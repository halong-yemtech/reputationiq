"use server";

import { refresh } from "next/cache";
import { fail, type ActionResult } from "@/lib/errors/action-result";
import { validateTemplateContent } from "@/lib/email/template";
import { audToMicros } from "@/lib/money";
import {
  campaignActionSchema,
  emailCampaignFormSchema,
  emailCampaignPayload,
  emailTemplateSchema,
  fieldErrors,
  identityStatusSchema,
  identityTrackingSchema,
  messageActionSchema,
  publicHolidaySchema,
  removePublicHolidaySchema,
  sendingIdentitySchema,
  templateActionSchema,
  templateVersionSchema,
  testEmailSchema,
  testInboxSchema,
} from "@/lib/validation/schemas";
import { callAsUser } from "./rpc";

/*
 * Sending identities (email.settings), templates (templates.manage /
 * templates.approve) and campaigns (campaigns.manage / campaigns.approve).
 * The database validates everything again; approval rules live there.
 */

const done = <T>(result: ActionResult<T>) => {
  if (result.ok) refresh();
  return result;
};

export async function saveSendingIdentity(input: unknown): Promise<ActionResult<string>> {
  const parsed = sendingIdentitySchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const v = parsed.data;
  return done(
    await callAsUser<string>("upsert_sending_identity", {
      p_organisation_id: v.organisationId,
      p_identity_id: v.identityId ?? null,
      p_identity: {
        label: v.label,
        from_name: v.fromName,
        from_address: v.fromAddress,
        reply_domain: v.replyDomain,
        provider_key: v.providerKey,
        company_name: v.companyName,
        company_abn: v.companyAbn || null,
        postal_address: v.postalAddress,
        daily_limit: v.dailyLimit,
        per_minute_limit: v.perMinuteLimit,
        cost_micros_per_email: audToMicros(v.costPerEmail),
      },
    }),
  );
}

export async function setSendingIdentityStatus(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = identityStatusSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const v = parsed.data;
  return done(await callAsUser("set_sending_identity_status", { p_identity_id: v.identityId, p_status: v.status, p_reason: v.reason ?? null }));
}

export async function saveEmailTemplate(input: unknown): Promise<ActionResult<string>> {
  const parsed = emailTemplateSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const v = parsed.data;
  return done(
    await callAsUser<string>("upsert_email_template", {
      p_organisation_id: v.organisationId,
      p_template_id: v.templateId ?? null,
      p_template: { category: v.category, name: v.name, description: v.description || null, is_commercial: v.isCommercial },
    }),
  );
}

export async function saveTemplateVersion(input: unknown): Promise<ActionResult<string>> {
  const parsed = templateVersionSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const v = parsed.data;
  const syntax = validateTemplateContent({ subject: v.subject, text_body: v.textBody, html_body: v.htmlBody || null });
  if (syntax) return fail(syntax, { textBody: [syntax] });
  return done(
    await callAsUser<string>("save_email_template_version", {
      p_template_id: v.templateId,
      p_version_id: v.versionId ?? null,
      p_content: {
        subject: v.subject,
        text_body: v.textBody,
        html_body: v.htmlBody || null,
        variables: v.requiredVariables.map((name) => ({ name, required: true })),
        locked_claims: v.lockedClaims,
      },
    }),
  );
}

export async function setTemplateVersionStatus(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = templateActionSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const v = parsed.data;
  return done(await callAsUser("set_email_template_version_status", { p_version_id: v.versionId, p_action: v.action, p_note: v.note ?? null }));
}

export async function sendTestEmail(input: unknown): Promise<ActionResult<string>> {
  const parsed = testEmailSchema.safeParse(input);
  if (!parsed.success) return fail("Choose an approved sending identity.");
  return done(await callAsUser<string>("send_test_email", { p_version_id: parsed.data.versionId, p_identity_id: parsed.data.identityId }));
}

export async function saveEmailCampaign(input: unknown): Promise<ActionResult<string>> {
  const parsed = emailCampaignFormSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  return done(
    await callAsUser<string>("upsert_email_campaign", {
      p_organisation_id: parsed.data.organisationId,
      p_campaign_id: parsed.data.campaignId ?? null,
      p_campaign: emailCampaignPayload(parsed.data),
    }),
  );
}

export async function setEmailCampaignStatus(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = campaignActionSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const v = parsed.data;
  return done(await callAsUser("set_email_campaign_status", { p_campaign_id: v.campaignId, p_action: v.action, p_reason: v.reason ?? null }));
}

export async function resolveEmailMessage(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = messageActionSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const v = parsed.data;
  return done(await callAsUser("resolve_email_message", { p_message_id: v.messageId, p_action: v.action, p_reason: v.reason }));
}

/** Outreach phase 1: the owner's test inbox, and whether test email really reaches it. */
export async function setTestInbox(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = testInboxSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const v = parsed.data;
  return done(
    await callAsUser("set_test_inbox", {
      p_organisation_id: v.organisationId,
      p_address: v.address || null,
      p_live: v.live,
      p_reason: v.reason,
    }),
  );
}

export async function setIdentityTracking(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = identityTrackingSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const v = parsed.data;
  return done(
    await callAsUser("set_identity_tracking", {
      p_identity_id: v.identityId,
      p_track_opens: v.trackOpens,
      p_track_clicks: v.trackClicks,
      p_reason: v.reason,
    }),
  );
}

export async function addPublicHoliday(input: unknown): Promise<ActionResult<string>> {
  const parsed = publicHolidaySchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const v = parsed.data;
  return done(
    await callAsUser<string>("add_public_holiday", {
      p_organisation_id: v.organisationId,
      p_date: v.date,
      p_state: v.state || null,
      p_name: v.name,
    }),
  );
}

export async function removePublicHoliday(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = removePublicHolidaySchema.safeParse(input);
  if (!parsed.success) return fail("The request was not valid.");
  return done(await callAsUser("remove_public_holiday", { p_holiday_id: parsed.data.holidayId }));
}
