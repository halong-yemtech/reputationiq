"use server";

import { refresh } from "next/cache";
import { fail, type ActionResult } from "@/lib/errors/action-result";
import { closeOrderSchema, fieldErrors, orderItemDecisionSchema, orderPageSchema } from "@/lib/validation/schemas";
import { callAsUser } from "./rpc";

/*
 * Website orders (orders.manage). The database decides: a review is accepted
 * only after a person verified it as a potential policy breach, an order is
 * accepted only when every review is decided, and only an owner turns the
 * public order page on.
 */

const done = <T>(result: ActionResult<T>) => {
  if (result.ok) refresh();
  return result;
};

export async function setOrderPage(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = orderPageSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const v = parsed.data;
  return done(
    await callAsUser("set_order_page", {
      p_organisation_id: v.organisationId,
      p_enabled: v.enabled,
      p_base_url: v.baseUrl || null,
      p_reason: v.reason,
    }),
  );
}

export async function decideOrderItem(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = orderItemDecisionSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const v = parsed.data;
  return done(await callAsUser("decide_order_item", { p_item_id: v.itemId, p_decision: v.decision, p_reason: v.reason || null }));
}

export async function closeReviewOrder(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = closeOrderSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const v = parsed.data;
  return done(await callAsUser("close_review_order", { p_order_id: v.orderId, p_action: v.action, p_reason: v.reason || null }));
}
