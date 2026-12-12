import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthShell } from "@/components/auth/auth-shell";
import { SignOutButton } from "@/components/auth/sign-out-button";
import { requireSession } from "@/server/auth/session";

export const metadata: Metadata = { title: "Access pending" };

export default async function OnboardingPage() {
  const session = await requireSession();
  if (session.active) redirect("/");
  return (
    <AuthShell
      title="Your access isn't set up yet"
      description={
        <>
          You are signed in as {session.email}, but your account has not been given a role yet. Ask an owner or
          administrator to add you under Administration → Staff, then sign in again.
        </>
      }
    >
      <SignOutButton />
    </AuthShell>
  );
}
