import "server-only";
import { redirect } from "next/navigation";
import { cache } from "react";
import { staffContextSchema, type Membership } from "@/lib/auth/context";
import type { Permission } from "@/lib/auth/permissions";
import { createClient } from "@/lib/supabase/server";

/**
 * Data access layer for identity. Every page, Server Action and Route Handler
 * that needs the caller's identity goes through here. The proxy's redirect is
 * only an optimisation; this check and the database's own checks are the
 * actual protection.
 *
 * The app serves one company. Every row in the database still carries the
 * company's id (row security, audit and the safety gates are built on it), but
 * nobody chooses it: a person works in the company their account belongs to.
 */

export type { Membership };

export interface Session {
  userId: string;
  email: string;
  fullName: string | null;
  /** Authenticator assurance level from the JWT: "aal2" once MFA is verified. */
  aal: string | null;
  memberships: Membership[];
  /** The company this person works in (null until an owner gives them access). */
  active: Membership | null;
}

export interface OrganisationSession extends Session {
  active: Membership;
}

export const getSession = cache(async (): Promise<Session | null> => {
  const supabase = await createClient();
  const { data: claimsData, error: claimsError } = await supabase.auth.getClaims();
  const claims = claimsData?.claims;
  if (claimsError || !claims?.sub) return null;

  const { data, error } = await supabase.rpc("get_my_context");
  if (error) throw new Error(`Could not load the staff context (${error.code ?? "unknown"}).`);
  const context = staffContextSchema.parse(data);
  if (!context.profile) return null;

  // One company per installation. An account left with more than one membership
  // (from before the single-company model) uses the first in name order.
  const active = context.memberships[0] ?? null;

  return {
    userId: context.profile.id,
    email: context.profile.email ?? "",
    fullName: context.profile.full_name,
    aal: typeof claims.aal === "string" ? claims.aal : null,
    memberships: context.memberships,
    active,
  };
});

/** For pages: redirects to /login when signed out. */
export async function requireSession(): Promise<Session> {
  const session = await getSession();
  if (!session) redirect("/login");
  return session;
}

/** For pages: also redirects to /onboarding when the person has no access to the company yet. */
export async function requireOrganisation(): Promise<OrganisationSession> {
  const session = await requireSession();
  if (!session.active) redirect("/onboarding");
  return session as OrganisationSession;
}

export function can(membership: Membership | null | undefined, permission: Permission): boolean {
  return Boolean(membership?.permissions.includes(permission));
}
