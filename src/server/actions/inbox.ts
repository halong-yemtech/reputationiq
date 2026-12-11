"use server";

import { refresh } from "next/cache";
import { fail, type ActionResult } from "@/lib/errors/action-result";
import { conversationActionSchema, conversationReplySchema, fieldErrors } from "@/lib/validation/schemas";
import { callAsUser } from "./rpc";

/*
 * Unified inbox: read state, takeover (inbox.reply), resuming automation
 * (inbox.resume_automation) and staff replies. A staff reply takes the
 * conversation over; it is written by a person, never generated.
 */

export async function updateConversation(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = conversationActionSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const v = parsed.data;
  const result = await callAsUser("update_conversation", {
    p_conversation_id: v.conversationId,
    p_action: v.action,
    p_reason: v.reason ?? null,
  });
  if (result.ok) refresh();
  return result;
}

export async function sendConversationReply(input: unknown): Promise<ActionResult<string>> {
  const parsed = conversationReplySchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const result = await callAsUser<string>("send_conversation_reply", {
    p_conversation_id: parsed.data.conversationId,
    p_body: parsed.data.body,
  });
  if (result.ok) refresh();
  return result;
}
