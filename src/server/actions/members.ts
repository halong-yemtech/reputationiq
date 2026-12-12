"use server";

import { refresh } from "next/cache";
import { fail, type ActionResult } from "@/lib/errors/action-result";
import { addMemberSchema, fieldErrors, updateMembershipSchema } from "@/lib/validation/schemas";
import { forgetStaffContexts } from "@/server/auth/session";
import { callAsUser } from "./rpc";

/** Adds an existing staff account (created by an administrator) to the organisation. */
export async function addMember(input: unknown): Promise<ActionResult<string>> {
  const parsed = addMemberSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const result = await callAsUser<string>("add_member_by_email", {
    p_organisation_id: parsed.data.organisationId,
    p_email: parsed.data.email,
    p_role_key: parsed.data.roleKey,
  });
  if (result.ok) {
    forgetStaffContexts();
    refresh();
  }
  return result;
}

export async function updateMembership(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = updateMembershipSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const result = await callAsUser("update_membership", {
    p_membership_id: parsed.data.membershipId,
    p_role_key: parsed.data.roleKey,
    p_status: parsed.data.status,
  });
  if (result.ok) {
    forgetStaffContexts();
    refresh();
  }
  return result;
}
