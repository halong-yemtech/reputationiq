import "server-only";
import { redirect } from "next/navigation";
import { cache } from "react";
import { staffContextSchema, type Membership, type StaffContext } from "@/lib/auth/context";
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

/*
 * The staff context (profile, membership, permissions) is kept in memory for a
 * minute per person and sign-in, so moving between pages does not wait for a
 * database round trip before the page's own queries can start. It only drives
 * what the interface offers: every query and action is still checked by the
 * database (row security and permission-checked RPCs), so a permission removed
 * elsewhere stops working at once even while a menu item lingers. Membership
 * changes made through this server clear it immediately.
 */
const CONTEXT_TTL_MS = 60_000;
const CONTEXT_CACHE_LIMIT = 1_000;
const contextCache = new Map<string, { sid: string; at: number; context: StaffContext }>();

/** Drops cached staff contexts, e.g. after a membership or role change. */
export function forgetStaffContexts(): void {
  contextCache.clear();
}

async function loadContext(supabase: Awaited<ReturnType<typeof createClient>>, userId: string, sid: string): Promise<StaffContext> {
  const hit = contextCache.get(userId);
  if (hit && hit.sid === sid && Date.now() - hit.at < CONTEXT_TTL_MS) return hit.context;
  const { data, error } = await supabase.rpc("get_my_context");
  if (error) throw new Error(`Could not load the staff context (${error.code ?? "unknown"}).`);
  const context = staffContextSchema.parse(data);
  // Only settled contexts are kept: someone waiting for access sees it as soon as it is granted.
  if (context.profile && context.memberships.length > 0) {
    if (contextCache.size >= CONTEXT_CACHE_LIMIT) {
      const oldest = contextCache.keys().next().value;
      if (oldest !== undefined) contextCache.delete(oldest);
    }
    contextCache.delete(userId);
    contextCache.set(userId, { sid, at: Date.now(), context });
  }
  return context;
}

export const getSession = cache(async (): Promise<Session | null> => {
  const supabase = await createClient();
  const { data: claimsData, error: claimsError } = await supabase.auth.getClaims();
  const claims = claimsData?.claims;
  if (claimsError || !claims?.sub) return null;

  // The sign-in's session id: a new sign-in never reuses a context cached for an earlier one.
  const sid = typeof claims.session_id === "string" ? claims.session_id : `iat:${String(claims.iat ?? "")}`;
  const context = await loadContext(supabase, claims.sub, sid);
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
