"use client";

import { LogOutIcon } from "lucide-react";
import { useTransition } from "react";
import { Button } from "@/components/ui/button";
import { signOut } from "@/server/actions/auth";

export function SignOutButton() {
  const [pending, startTransition] = useTransition();
  return (
    <Button variant="outline" className="w-full" disabled={pending} loading={pending} onClick={() => startTransition(() => signOut())}>
      <LogOutIcon /> {pending ? "Signing out…" : "Sign out"}
    </Button>
  );
}
