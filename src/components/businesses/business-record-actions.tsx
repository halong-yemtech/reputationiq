"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { GitMergeIcon, RefreshCwIcon } from "lucide-react";
import { useState, useTransition } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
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
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { REASON_MAX, REASON_MIN } from "@/lib/validation/schemas";
import { mergeBusinesses, requestBusinessRefresh } from "@/server/actions/businesses";

/** Queue a details refresh from one of the providers that lists this business. */
function RefreshMenu({ businessId, providerKeys }: { businessId: string; providerKeys: string[] }) {
  const [pending, startTransition] = useTransition();
  const refresh = (providerKey: string) =>
    startTransition(async () => {
      const result = await requestBusinessRefresh({ businessId, providerKey });
      if (result.ok) toast.success("Refresh queued. Fresh data is skipped at no cost.");
      else toast.error(result.error);
    });
  if (providerKeys.length === 0) {
    return (
      <Button variant="outline" disabled title="No provider lists this business.">
        <RefreshCwIcon /> Refresh
      </Button>
    );
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" disabled={pending} loading={pending}>
          <RefreshCwIcon /> {pending ? "Queuing…" : "Refresh"}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {providerKeys.map((key) => (
          <DropdownMenuItem key={key} onSelect={() => refresh(key)}>
            From {key}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const mergeSchema = z.object({
  mergeBusinessId: z.uuid("Paste the other record's ID from its page address."),
  reason: z.string().trim().min(REASON_MIN, `At least ${REASON_MIN} characters.`).max(REASON_MAX),
});

/** Fold another record into this one when the duplicate queue did not catch it. */
function MergeIntoDialog({ businessId, businessName }: { businessId: string; businessName: string }) {
  const [open, setOpen] = useState(false);
  const form = useForm<z.infer<typeof mergeSchema>>({
    resolver: zodResolver(mergeSchema),
    defaultValues: { mergeBusinessId: "", reason: "" },
  });
  const errors = form.formState.errors;
  const submit = form.handleSubmit(async (values) => {
    const result = await mergeBusinesses({ keepBusinessId: businessId, ...values });
    if (result.ok) {
      toast.success("Records merged.");
      setOpen(false);
      form.reset();
    } else {
      form.setError(result.fieldErrors?.reason ? "reason" : "mergeBusinessId", {
        message: result.fieldErrors?.reason?.[0] ?? result.fieldErrors?.mergeBusinessId?.[0] ?? result.error,
      });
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
      <DialogTrigger asChild>
        <Button variant="outline">
          <GitMergeIcon /> Merge a duplicate
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Merge a duplicate into “{businessName}”</DialogTitle>
            <DialogDescription>
              The other record&apos;s identifiers, locations and snapshots move onto this one, and it is marked as
              merged. Merges are recorded permanently.
            </DialogDescription>
          </DialogHeader>
          <Field data-invalid={Boolean(errors.mergeBusinessId)}>
            <FieldLabel htmlFor="merge-id">Duplicate record ID</FieldLabel>
            <Input id="merge-id" className="font-mono" autoComplete="off" {...form.register("mergeBusinessId")} />
            <FieldDescription>The ID is the last part of the duplicate&apos;s page address.</FieldDescription>
            <FieldError errors={[errors.mergeBusinessId]} />
          </Field>
          <Field data-invalid={Boolean(errors.reason)}>
            <FieldLabel htmlFor="merge-reason">Why they are the same business</FieldLabel>
            <Textarea id="merge-reason" rows={3} {...form.register("reason")} />
            <FieldError errors={[errors.reason]} />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={form.formState.isSubmitting}>
              {form.formState.isSubmitting ? "Merging…" : "Merge"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function BusinessRecordActions({
  businessId,
  businessName,
  providerKeys,
}: {
  businessId: string;
  businessName: string;
  providerKeys: string[];
}) {
  return (
    <div className="flex flex-wrap gap-2">
      <MergeIntoDialog businessId={businessId} businessName={businessName} />
      <RefreshMenu businessId={businessId} providerKeys={providerKeys} />
    </div>
  );
}
