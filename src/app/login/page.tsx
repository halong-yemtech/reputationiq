import type { Metadata } from "next";
import { AuthShell } from "@/components/auth/auth-shell";
import { LoginForm } from "@/components/auth/login-form";
import { safeNextPath } from "@/lib/validation/schemas";

export const metadata: Metadata = { title: "Sign in" };

export default async function LoginPage({ searchParams }: PageProps<"/login">) {
  const params = await searchParams;
  const rawNext = typeof params.next === "string" ? params.next : undefined;
  const next = rawNext ? safeNextPath(rawNext) : undefined;

  return (
    <AuthShell
      title="Staff sign in"
      description="Accounts are created by an administrator. There is no public sign-up."
    >
      <LoginForm next={next} />
    </AuthShell>
  );
}
