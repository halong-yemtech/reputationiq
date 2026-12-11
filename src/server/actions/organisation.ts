"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { fail, type ActionResult } from "@/lib/errors/action-result";
import { createOrganisationSchema, fieldErrors } from "@/lib/validation/schemas";
import { ACTIVE_ORG_COOKIE, getSession } from "@/server/auth/session";
import { callAsUser } from "./rpc";

const COOKIE_OPTIONS = { httpOnly: true, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production", path: "/" };

export async function createOrganisation(
  _previous: ActionResult<string> | null,
  formData: FormData,
): Promise<ActionResult<string>> {
  const parsed = createOrganisationSchema.safeParse({ name: formData.get("name") });
  if (!parsed.success) return fail("Check the organisation name.", fieldErrors(parsed.error));
  const result = await callAsUser<string>("create_organisation", { p_name: parsed.data.name });
  if (!result.ok) return result;
  (await cookies()).set(ACTIVE_ORG_COOKIE, result.data, COOKIE_OPTIONS);
  redirect("/automation");
}

/** Switches the active organisation; only to one the user actively belongs to. */
export async function switchOrganisation(organisationId: string): Promise<ActionResult<null>> {
  const session = await getSession();
  if (!session) return fail("Your session has expired. Please sign in again.");
  if (!session.memberships.some((m) => m.organisation_id === organisationId)) {
    return fail("You are not a member of that organisation.");
  }
  (await cookies()).set(ACTIVE_ORG_COOKIE, organisationId, COOKIE_OPTIONS);
  redirect("/automation");
}
