"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { RefreshCwIcon, SaveIcon, SlidersHorizontalIcon } from "lucide-react";
import { useState, useTransition } from "react";
import { Controller, useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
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
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import type { DeliverabilityIdentity } from "@/lib/data/queries";
import { identityDeliverabilitySchema, type IdentityDeliverabilityValues } from "@/lib/validation/schemas";
import { requestIdentityDnsCheck, setIdentityDeliverability } from "@/server/actions/deliverability";

export function DnsCheckButton({ identityId, size = "sm" }: { identityId: string; size?: "sm" | "default" }) {
  const [pending, start] = useTransition();
  return (
    <Button
      size={size}
      variant="outline"
      disabled={pending} loading={pending}
      onClick={() =>
        start(async () => {
          const r = await requestIdentityDnsCheck({ identityId });
          if (r.ok) toast.success("DNS check queued. Results appear here within a minute.");
          else toast.error(r.error);
        })
      }
    >
      <RefreshCwIcon className={pending ? "animate-spin" : undefined} /> Check DNS
    </Button>
  );
}

/** Warm-up, pacing and the DNS records the check expects, for one identity. */
export function DeliverabilitySettingsDialog({ identity }: { identity: DeliverabilityIdentity }) {
  const [open, setOpen] = useState(false);
  const form = useForm<IdentityDeliverabilityValues>({
    resolver: zodResolver(identityDeliverabilitySchema),
    defaultValues: {
      identityId: identity.id,
      warmupEnabled: identity.warmup_enabled,
      minGapSeconds: identity.min_gap_seconds,
      perDomainHourlyLimit: identity.per_domain_hourly_limit,
      spfInclude: identity.spf_include,
      dkimRecords: identity.dkim_records.join("\n"),
      returnPathHost: identity.return_path_host,
      inboundMxHost: identity.inbound_mx_host,
      reason: "",
    },
  });
  const e = form.formState.errors;
  const warmup = useWatch({ control: form.control, name: "warmupEnabled" });
  const gap = Number(useWatch({ control: form.control, name: "minGapSeconds" }));
  const needsReason = (identity.warmup_enabled && !warmup) || (identity.min_gap_seconds > 0 && gap === 0);

  const submit = form.handleSubmit(async (values) => {
    const r = await setIdentityDeliverability(values);
    if (r.ok) {
      toast.success("Deliverability settings saved.");
      setOpen(false);
    } else {
      for (const [k, m] of Object.entries(r.fieldErrors ?? {})) form.setError(k as keyof IdentityDeliverabilityValues, { message: m[0] });
      if (!r.fieldErrors) form.setError("reason", { message: r.error });
    }
  });

  const text = (name: keyof IdentityDeliverabilityValues, label: string, hint?: string, type = "text") => (
    <Field data-invalid={Boolean(e[name])}>
      <FieldLabel htmlFor={`dl-${name}`}>{label}</FieldLabel>
      <Input id={`dl-${name}`} type={type} {...form.register(name)} />
      {hint ? <FieldDescription>{hint}</FieldDescription> : null}
      <FieldError errors={[e[name]]} />
    </Field>
  );

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant="ghost">
          <SlidersHorizontalIcon /> Settings
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-2xl">
        <form onSubmit={submit} className="space-y-5">
          <DialogHeader>
            <DialogTitle>Deliverability settings · {identity.label}</DialogTitle>
            <DialogDescription>
              Pacing and warm-up apply to real identities; simulated mail never reaches a mailbox provider. Changing what the DNS check
              expects clears the verified flags until the next check.
            </DialogDescription>
          </DialogHeader>

          <section className="space-y-3">
            <h3 className="text-sm font-medium text-foreground">Volume and pacing</h3>
            <Field orientation="horizontal" className="rounded-lg border p-3">
              <div className="flex-1">
                <FieldLabel htmlFor="dl-warmup">Warm-up</FieldLabel>
                <FieldDescription>Start at 20 emails a day and rise over six weeks to the daily limit ({identity.daily_limit}).</FieldDescription>
              </div>
              <Controller
                control={form.control}
                name="warmupEnabled"
                render={({ field }) => <Switch id="dl-warmup" checked={field.value} onCheckedChange={field.onChange} />}
              />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              {text("minGapSeconds", "Seconds between emails", "Plus up to 30 seconds of random jitter. 60 to 180 looks like a person.", "number")}
              {text("perDomainHourlyLimit", "Emails an hour to one receiving domain", "Spreads mail to gmail.com, bigpond.com and others.", "number")}
            </div>
          </section>

          <section className="space-y-3">
            <h3 className="text-sm font-medium text-foreground">DNS records the check expects</h3>
            <div className="grid gap-3 sm:grid-cols-2">
              {text("spfInclude", "SPF include", "The include MailerSend shows for the domain.")}
              {text("returnPathHost", "Return-path host", `CNAME <host>.${identity.from_domain} → mailersend.net`)}
              {text("inboundMxHost", "Inbound MX host", `MX on ${identity.reply_domain} for replies.`)}
            </div>
            <Field data-invalid={Boolean(e.dkimRecords)}>
              <FieldLabel htmlFor="dl-dkim">DKIM record names</FieldLabel>
              <Textarea id="dl-dkim" rows={2} placeholder={`ms1._domainkey.${identity.from_domain}`} {...form.register("dkimRecords")} />
              <FieldDescription>One per line, exactly as MailerSend&apos;s domain page shows them (up to four).</FieldDescription>
              <FieldError errors={[e.dkimRecords]} />
            </Field>
          </section>

          {needsReason ? (
            <Field data-invalid={Boolean(e.reason)}>
              <FieldLabel htmlFor="dl-reason">Reason</FieldLabel>
              <Textarea id="dl-reason" rows={2} {...form.register("reason")} />
              <FieldDescription>Turning warm-up or pacing off is audited and needs at least 10 characters.</FieldDescription>
              <FieldError errors={[e.reason]} />
            </Field>
          ) : (
            <FieldError errors={[e.reason]} />
          )}

          <DialogFooter>
            <Button type="submit" disabled={form.formState.isSubmitting}>
              <SaveIcon /> Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
