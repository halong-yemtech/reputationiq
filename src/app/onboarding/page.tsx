import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AuthShell } from "@/components/auth/auth-shell";
import { CreateOrganisationForm } from "@/components/auth/create-organisation-form";
import { requireSession } from "@/server/auth/session";

export const metadata: Metadata = { title: "Set up" };

export default async function OnboardingPage() {
  const session = await requireSession();
  if (session.active) redirect("/automation");
  return (
    <AuthShell
      title="Create your organisation"
      description={
        <>
          Signed in as {session.email}. You are not a member of any organisation yet. Create one, or ask an
          administrator to add you to theirs.
        </>
      }
    >
      <CreateOrganisationForm />
    </AuthShell>
  );
}
