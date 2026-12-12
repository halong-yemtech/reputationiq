"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { GlobeLockIcon, PlusIcon, TrashIcon } from "lucide-react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import type { z } from "zod";
import { DateTime } from "@/components/common/date-time";
import { EmptyState } from "@/components/common/empty-state";
import { ReasonDialog } from "@/components/common/reason-dialog";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { AllowedHostRow } from "@/lib/data/queries";
import { setAllowedHostSchema } from "@/lib/validation/schemas";
import { setAllowedHost } from "@/server/actions/providers";

type HostInput = z.input<typeof setAllowedHostSchema>;

/**
 * Approved provider destinations (SSRF protection). Only owners can change
 * the list; removing a host suspends approved providers that use it.
 */
export function AllowedHosts({
  organisationId,
  hosts,
  canChange,
}: {
  organisationId: string;
  hosts: AllowedHostRow[];
  canChange: boolean;
}) {
  const form = useForm<HostInput>({
    resolver: zodResolver(setAllowedHostSchema),
    defaultValues: { organisationId, host: "", allowed: true, note: "" },
  });
  const errors = form.formState.errors;
  const add = form.handleSubmit(async (values) => {
    const result = await setAllowedHost({ ...values, note: values.note || undefined });
    if (result.ok) {
      toast.success(`${values.host} approved as a destination.`);
      form.reset({ organisationId, host: "", allowed: true, note: "" });
    } else {
      form.setError("host", { message: result.fieldErrors?.host?.[0] ?? result.error });
    }
  });
  const remove = (host: string) => async (note: string | undefined) => {
    const result = await setAllowedHost({ organisationId, host, allowed: false, note });
    if (result.ok) toast.success(`${host} removed. Providers using it were suspended.`);
    return result;
  };
  return (
    <div className="space-y-4">
      {hosts.length === 0 ? (
        <EmptyState
          icon={GlobeLockIcon}
          title="No approved destinations"
          description="HTTP providers cannot be saved until one is added."
          className="rounded-md border py-8"
        />
      ) : (
        <ul className="divide-y rounded-md border">
          {hosts.map((h) => (
            <li key={h.host} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
              <div className="min-w-0">
                <div className="font-mono">{h.host}</div>
                <div className="text-xs text-foreground-light">
                  Added <DateTime value={h.created_at} />
                  {h.note ? ` · ${h.note}` : ""}
                </div>
              </div>
              {canChange ? (
                <ReasonDialog
                  trigger={
                    <Button size="sm" variant="destructive" aria-label={`Remove ${h.host}`}>
                      <TrashIcon /> Remove
                    </Button>
                  }
                  title={`Remove ${h.host}?`}
                  description="Approved providers that call this host are suspended immediately and cannot be approved again until it is re-added."
                  confirmLabel="Remove host"
                  required
                  destructive
                  onConfirm={remove(h.host)}
                />
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {canChange ? (
        <form onSubmit={add} className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-start">
          <Field data-invalid={Boolean(errors.host)}>
            <FieldLabel htmlFor="allowed-host">Hostname</FieldLabel>
            <Input id="allowed-host" placeholder="api.provider.com" autoComplete="off" {...form.register("host")} />
            <FieldDescription>Exact host only: no scheme, port, path, wildcard or IP address.</FieldDescription>
            <FieldError errors={[errors.host]} />
          </Field>
          <Field data-invalid={Boolean(errors.note)}>
            <FieldLabel htmlFor="allowed-host-note">Note (optional)</FieldLabel>
            <Input id="allowed-host-note" placeholder="Contract or licence reference" {...form.register("note")} />
            <FieldError errors={[errors.note]} />
          </Field>
          <Button type="submit" className="sm:mt-6" disabled={form.formState.isSubmitting}>
            <PlusIcon /> Approve host
          </Button>
        </form>
      ) : (
        <p className="text-xs text-foreground-light">Only an owner can change approved destinations.</p>
      )}
    </div>
  );
}
