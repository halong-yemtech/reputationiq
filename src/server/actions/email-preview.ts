"use server";

import { z } from "zod";
import {
  emailMessagePreviewSchema,
  emailPreviewContextSchema,
  previewBusinessOptionSchema,
  type EmailMessagePreview,
  type EmailPreviewContext,
  type PreviewBusinessOption,
} from "@/lib/data/queries";
import { fail, ok, type ActionResult } from "@/lib/errors/action-result";
import { getSession } from "@/server/auth/session";
import { callAsUser } from "./rpc";

/**
 * Email preview (EMAIL_ENGINE.md §2.5). Read-only: the database checks the
 * member's permissions, and nothing here sends email or changes a record.
 */

const contextInput = z.object({ businessId: z.uuid(), identityId: z.uuid().optional() });

async function activeOrganisation(): Promise<string | null> {
  return (await getSession())?.active?.organisation_id ?? null;
}

/** A business's real template values, the contact a campaign would email and the sending identity used. */
export async function loadEmailPreviewContext(input: unknown): Promise<ActionResult<EmailPreviewContext>> {
  const parsed = contextInput.safeParse(input);
  if (!parsed.success) return fail("Choose a business to preview with.");
  const orgId = await activeOrganisation();
  if (!orgId) return fail("Your session has expired. Please sign in again.");
  const result = await callAsUser<unknown>("get_email_preview_context", {
    p_organisation_id: orgId,
    p_business_id: parsed.data.businessId,
    p_identity_id: parsed.data.identityId ?? null,
  });
  if (!result.ok) return result;
  const context = emailPreviewContextSchema.safeParse(result.data);
  return context.success ? ok(context.data) : fail("The preview returned an unexpected result. Try again.");
}

/** Up to eight businesses matching the text (newest first when it is empty), for the preview's picker. */
export async function searchPreviewBusinesses(query: unknown): Promise<ActionResult<PreviewBusinessOption[]>> {
  const text = typeof query === "string" ? query.trim().slice(0, 100) : "";
  const orgId = await activeOrganisation();
  if (!orgId) return fail("Your session has expired. Please sign in again.");
  const result = await callAsUser<unknown>("list_businesses", {
    p_organisation_id: orgId,
    p_filters: text ? { q: text } : {},
    p_limit: 8,
  });
  if (!result.ok) return result;
  const rows = z.object({ rows: z.array(previewBusinessOptionSchema) }).safeParse(result.data);
  return rows.success ? ok(rows.data.rows) : fail("Search returned an unexpected result. Try again.");
}

/** One queued, held or sent message as the pre-send gate would compose it. */
export async function loadEmailMessagePreview(messageId: unknown): Promise<ActionResult<EmailMessagePreview>> {
  const id = z.uuid().safeParse(messageId);
  if (!id.success) return fail("That email could not be found.");
  const result = await callAsUser<unknown>("get_email_message_preview", { p_message_id: id.data });
  if (!result.ok) return result;
  const preview = emailMessagePreviewSchema.safeParse(result.data);
  return preview.success ? ok(preview.data) : fail("The preview returned an unexpected result. Try again.");
}
