"use client";

import { useActionState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { ActionResult } from "@/lib/errors/action-result";
import { createOrganisation } from "@/server/actions/organisation";

export function CreateOrganisationForm() {
  const [state, action, pending] = useActionState<ActionResult<string> | null, FormData>(createOrganisation, null);
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  return (
    <form action={action}>
      <FieldGroup>
        {state && !state.ok && !errors ? (
          <Alert variant="destructive">
            <AlertDescription>{state.error}</AlertDescription>
          </Alert>
        ) : null}
        <Field data-invalid={Boolean(errors?.name)}>
          <FieldLabel htmlFor="name">Organisation name</FieldLabel>
          <Input id="name" name="name" required minLength={2} maxLength={200} aria-invalid={Boolean(errors?.name)} />
          <FieldDescription>
            You become its owner. It starts in simulation mode with every automation paused.
          </FieldDescription>
          <FieldError errors={errors?.name?.map((message) => ({ message }))} />
        </Field>
        <Button type="submit" disabled={pending}>
          {pending ? "Creating…" : "Create organisation"}
        </Button>
      </FieldGroup>
    </form>
  );
}
