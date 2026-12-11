"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { fail, type ActionResult } from "@/lib/errors/action-result";
import { createClient } from "@/lib/supabase/server";
import { fieldErrors, safeNextPath, signInSchema } from "@/lib/validation/schemas";
import { ACTIVE_ORG_COOKIE } from "@/server/auth/session";

export async function signIn(_previous: ActionResult<null> | null, formData: FormData): Promise<ActionResult<null>> {
  const parsed = signInSchema.safeParse({
    email: formData.get("email"),
    password: formData.get("password"),
    next: formData.get("next") ?? undefined,
  });
  if (!parsed.success) return fail("Check your email and password.", fieldErrors(parsed.error));

  const supabase = await createClient();
  const { error } = await supabase.auth.signInWithPassword({
    email: parsed.data.email,
    password: parsed.data.password,
  });
  if (error) return fail(signInErrorMessage(error));
  redirect(safeNextPath(parsed.data.next, "/"));
}

/** Same message for unknown email and wrong password (no account enumeration). */
function signInErrorMessage(error: { status?: number; name?: string }): string {
  if (error.status === 429) return "Too many attempts. Wait a minute and try again.";
  if (!error.status || error.status >= 500 || error.name === "AuthRetryableFetchError") {
    return "Sign-in is temporarily unavailable. Please try again shortly.";
  }
  return "Incorrect email or password.";
}

export async function signOut(): Promise<void> {
  const supabase = await createClient();
  await supabase.auth.signOut();
  (await cookies()).delete(ACTIVE_ORG_COOKIE);
  redirect("/login");
}
