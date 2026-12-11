"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useState, type ReactNode } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import type { ActionResult } from "@/lib/errors/action-result";
import { REASON_MAX, REASON_MIN } from "@/lib/validation/schemas";

/**
 * Confirmation dialog that collects a reason, validated with React Hook Form
 * + Zod, and submits it to a Server Action. The reason is stored in the audit
 * log by the database.
 */
export function ReasonDialog({
  trigger,
  title,
  description,
  confirmLabel,
  reasonLabel = "Reason",
  reasonHint,
  required,
  minLength = REASON_MIN,
  maxLength = REASON_MAX,
  destructive,
  onConfirm,
}: {
  trigger: ReactNode;
  title: string;
  description: ReactNode;
  confirmLabel: string;
  reasonLabel?: string;
  reasonHint?: string;
  required: boolean;
  /** Length limits; some decisions need a fuller explanation than the defaults. */
  minLength?: number;
  maxLength?: number;
  destructive?: boolean;
  onConfirm: (reason: string | undefined) => Promise<ActionResult<unknown>>;
}) {
  const [open, setOpen] = useState(false);
  const schema = z.object({
    reason: required
      ? z.string().trim().min(minLength, `At least ${minLength} characters.`).max(maxLength)
      : z.string().trim().max(maxLength),
  });
  const form = useForm<z.infer<typeof schema>>({ resolver: zodResolver(schema), defaultValues: { reason: "" } });
  const error = form.formState.errors.reason;

  const submit = form.handleSubmit(async ({ reason }) => {
    const result = await onConfirm(reason || undefined);
    if (result.ok) {
      setOpen(false);
      form.reset();
    } else {
      form.setError("reason", { message: result.fieldErrors?.reason?.[0] ?? result.error });
    }
  });

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) form.reset();
      }}
    >
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent>
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          <Field data-invalid={Boolean(error)}>
            <FieldLabel htmlFor="reason">
              {reasonLabel}
              {required ? "" : " (optional)"}
            </FieldLabel>
            <Textarea id="reason" rows={3} aria-invalid={Boolean(error)} {...form.register("reason")} />
            {reasonHint ? <FieldDescription>{reasonHint}</FieldDescription> : null}
            <FieldError errors={[error]} />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant={destructive ? "destructive" : "default"} disabled={form.formState.isSubmitting}>
              {form.formState.isSubmitting ? "Working…" : confirmLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
