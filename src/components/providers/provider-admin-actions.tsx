"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { ArchiveIcon, CheckIcon, KeyRoundIcon, PauseIcon, PencilIcon } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { DateTime } from "@/components/common/date-time";
import { ReasonDialog } from "@/components/common/reason-dialog";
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
import { Input } from "@/components/ui/input";
import type { ProviderConfigRow } from "@/lib/data/queries";
import { nextStates, providerConfigMachine } from "@/lib/state-machines/definitions";
import { setProviderCredentialSchema } from "@/lib/validation/schemas";
import { setProviderCredential, setProviderStatus } from "@/server/actions/providers";

type Status = ProviderConfigRow["status"];

const ACTIONS: Record<Exclude<Status, never>, { label: string; icon: typeof CheckIcon; description: string }> = {
  approved: {
    label: "Approve",
    icon: CheckIcon,
    description:
      "Campaigns and refreshes may then call this provider, within its limits. In simulation mode HTTP providers still return synthetic data.",
  },
  suspended: {
    label: "Suspend",
    icon: PauseIcon,
    description: "No new calls are made. Runs using it fail over to their fallback provider or pause.",
  },
  draft: {
    label: "Return to draft",
    icon: PencilIcon,
    description: "The provider stops being used until it is approved again.",
  },
  retired: {
    label: "Retire",
    icon: ArchiveIcon,
    description: "Retired providers can never be used or changed again. Their request history is kept.",
  },
};

/** Status transitions for a provider (providers.manage). The database re-checks approval prerequisites. */
export function ProviderStatusActions({ provider }: { provider: ProviderConfigRow }) {
  const change = (status: Status) => async (reason: string | undefined) => {
    const result = await setProviderStatus({ providerConfigId: provider.id, status, reason });
    if (result.ok) toast.success(`${provider.name}: ${ACTIONS[status].label.toLowerCase()} done.`);
    return result;
  };
  return (
    <div className="flex flex-wrap gap-2">
      {nextStates(providerConfigMachine, provider.status)
        // A file source can never be approved again (approval needs an enabled capability), so the only stop is retiring it.
        .filter((status) => provider.kind !== "file" || status === "retired")
        .map((status) => {
        const action = ACTIONS[status];
        const Icon = action.icon;
        const needsReason = status === "suspended" || status === "retired";
        return (
          <ReasonDialog
            key={status}
            trigger={
              <Button variant={status === "approved" ? "default" : status === "retired" ? "destructive" : "outline"}>
                <Icon /> {action.label}
              </Button>
            }
            title={`${action.label}: ${provider.name}`}
            description={action.description}
            confirmLabel={action.label}
            required={needsReason}
            destructive={status === "retired"}
            onConfirm={change(status)}
          />
        );
      })}
    </div>
  );
}

type CredentialInput = z.input<typeof setProviderCredentialSchema>;

/**
 * Write-only credential entry. The value goes to Supabase Vault through the
 * database and is never returned; only the time it was set is shown.
 */
export function CredentialForm({ provider }: { provider: ProviderConfigRow }) {
  const [open, setOpen] = useState(false);
  const form = useForm<CredentialInput>({
    resolver: zodResolver(setProviderCredentialSchema),
    defaultValues: { providerConfigId: provider.id, secret: "" },
  });
  const error = form.formState.errors.secret;
  const close = () => {
    setOpen(false);
    form.reset({ providerConfigId: provider.id, secret: "" });
  };
  const submit = form.handleSubmit(async (values) => {
    const result = await setProviderCredential(values);
    if (result.ok) {
      toast.success("Credential stored. It cannot be viewed again.");
      close();
    } else {
      form.setError("secret", { message: result.fieldErrors?.secret?.[0] ?? result.error });
    }
  });
  return (
    <div className="flex flex-wrap items-center gap-3 text-sm">
      <span className="text-foreground-light">
        {provider.credential_set_at ? (
          <>
            Credential set <DateTime value={provider.credential_set_at} />
          </>
        ) : (
          "No credential set"
        )}
      </span>
      <Dialog open={open} onOpenChange={(next) => (next ? setOpen(true) : close())}>
        <DialogTrigger asChild>
          <Button variant="outline" size="sm" disabled={provider.auth_type === "none" || provider.status === "retired"}>
            <KeyRoundIcon /> {provider.credential_set_at ? "Replace credential" : "Set credential"}
          </Button>
        </DialogTrigger>
        <DialogContent>
          <form onSubmit={submit} className="space-y-4" autoComplete="off">
            <DialogHeader>
              <DialogTitle>{provider.credential_set_at ? "Replace" : "Set"} the credential for {provider.name}</DialogTitle>
              <DialogDescription>
                Stored encrypted in the database vault and used only by the server-side worker. It is never shown again,
                logged or sent to the browser. Replacing it is recorded in the audit log (without the value).
              </DialogDescription>
            </DialogHeader>
            <Field data-invalid={Boolean(error)}>
              <FieldLabel htmlFor="provider-secret">
                {provider.auth_type === "basic" ? "username:password" : "API key or token"}
              </FieldLabel>
              <Input
                id="provider-secret"
                type="password"
                autoComplete="new-password"
                spellCheck={false}
                aria-invalid={Boolean(error)}
                {...form.register("secret")}
              />
              <FieldDescription>8 to 4,096 printable characters.</FieldDescription>
              <FieldError errors={[error]} />
            </Field>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={close}>
                Cancel
              </Button>
              <Button type="submit" disabled={form.formState.isSubmitting}>
                {form.formState.isSubmitting ? "Storing…" : "Store credential"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
