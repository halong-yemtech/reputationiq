"use client";

import { useActionState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { ActionResult } from "@/lib/errors/action-result";
import { signIn } from "@/server/actions/auth";

export function LoginForm({ next }: { next?: string }) {
  const [state, action, pending] = useActionState<ActionResult<null> | null, FormData>(signIn, null);
  const errors = state && !state.ok ? state.fieldErrors : undefined;

  return (
    <form action={action} noValidate>
      <FieldGroup>
        {state && !state.ok && !errors ? (
          <Alert variant="destructive">
            <AlertDescription>{state.error}</AlertDescription>
          </Alert>
        ) : null}
        <Field data-invalid={Boolean(errors?.email)}>
          <FieldLabel htmlFor="email">Email</FieldLabel>
          <Input id="email" name="email" type="email" autoComplete="username" required aria-invalid={Boolean(errors?.email)} />
          <FieldError errors={errors?.email?.map((message) => ({ message }))} />
        </Field>
        <Field data-invalid={Boolean(errors?.password)}>
          <FieldLabel htmlFor="password">Password</FieldLabel>
          <Input
            id="password"
            name="password"
            type="password"
            autoComplete="current-password"
            required
            aria-invalid={Boolean(errors?.password)}
          />
          <FieldError errors={errors?.password?.map((message) => ({ message }))} />
        </Field>
        {next ? <input type="hidden" name="next" value={next} /> : null}
        <Button type="submit" disabled={pending} loading={pending} className="w-full">
          {pending ? "Signing in…" : "Sign in"}
        </Button>
      </FieldGroup>
    </form>
  );
}
