"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { FlaskConicalIcon, PlusIcon, SaveIcon, Trash2Icon } from "lucide-react";
import { useRouter } from "next/navigation";
import { Controller, useFieldArray, useForm } from "react-hook-form";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { AU_STATES, INDUSTRIES } from "@/lib/discovery/reference";
import { emailCampaignFormSchema as campaignFormSchema, type EmailCampaignFormValues as CampaignFormValues } from "@/lib/validation/schemas";
import { saveEmailCampaign } from "@/server/actions/email";

const DAYS = [
  [1, "Mon"],
  [2, "Tue"],
  [3, "Wed"],
  [4, "Thu"],
  [5, "Fri"],
  [6, "Sat"],
  [7, "Sun"],
] as const;

export interface CampaignFormOptions {
  identities: { id: string; label: string; status: string }[];
  versions: { id: string; label: string; category: string }[];
}

/** Toggle buttons for a multi-select (states, industries, days). */
export function MultiToggle<T extends string | number>({
  options,
  value,
  onChange,
}: {
  options: readonly (readonly [T, string])[];
  value: T[];
  onChange: (v: T[]) => void;
}) {
  return (
    <div className="flex flex-wrap gap-1">
      {options.map(([key, label]) => {
        const on = value.includes(key);
        return (
          <Button
            key={String(key)}
            type="button"
            size="sm"
            variant={on ? "default" : "outline"}
            aria-pressed={on}
            onClick={() => onChange(on ? value.filter((v) => v !== key) : [...value, key])}
          >
            {label}
          </Button>
        );
      })}
    </div>
  );
}

/** Saving a material change to an approved or paused campaign sends it back for approval (enforced in the database). */
export function CampaignForm({
  organisationId,
  campaignId,
  initial,
  options,
}: {
  organisationId: string;
  campaignId?: string;
  initial: Omit<CampaignFormValues, "organisationId" | "campaignId">;
  options: CampaignFormOptions;
}) {
  const router = useRouter();
  const form = useForm<CampaignFormValues>({
    resolver: zodResolver(campaignFormSchema),
    defaultValues: { organisationId, campaignId, ...initial },
  });
  const steps = useFieldArray({ control: form.control, name: "steps" });
  const errors = form.formState.errors;
  const submit = form.handleSubmit(async (values) => {
    const r = await saveEmailCampaign(values);
    if (r.ok) {
      toast.success(campaignId ? "Campaign saved." : "Campaign created as a draft.");
      router.push(`/email/campaigns/${r.data}`);
    } else {
      toast.error(r.error);
      for (const [k, msgs] of Object.entries(r.fieldErrors ?? {})) form.setError(k as never, { message: msgs[0] });
    }
  });

  return (
    <form onSubmit={submit} className="space-y-6">
      <Alert>
        <FlaskConicalIcon />
        <AlertTitle>Test campaign (outreach phase 1)</AlertTitle>
        <AlertDescription>
          Every email in this campaign goes to the test inbox set under Administration, Email, never to the business. The business&apos;s
          address is kept as the intended recipient, and replies, bounces and unsubscribes on test email change nothing for the business.
        </AlertDescription>
      </Alert>
      <div className="grid gap-4 md:grid-cols-2">
        <Field data-invalid={Boolean(errors.name)}>
          <FieldLabel htmlFor="cp-name">Name</FieldLabel>
          <Input id="cp-name" {...form.register("name")} />
          <FieldError errors={[errors.name]} />
        </Field>
        <Field data-invalid={Boolean(errors.sendingIdentityId)}>
          <FieldLabel htmlFor="cp-identity">Sending identity</FieldLabel>
          <Controller
            control={form.control}
            name="sendingIdentityId"
            render={({ field }) => (
              <Select value={field.value || undefined} onValueChange={field.onChange}>
                <SelectTrigger id="cp-identity" className="w-full">
                  <SelectValue placeholder="Choose an identity" />
                </SelectTrigger>
                <SelectContent>
                  {options.identities.map((i) => (
                    <SelectItem key={i.id} value={i.id}>
                      {i.label} {i.status !== "approved" ? `(${i.status.replace("_", " ")})` : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          />
          <FieldError errors={[errors.sendingIdentityId]} />
        </Field>
      </div>
      <Field>
        <FieldLabel htmlFor="cp-desc">Description (optional)</FieldLabel>
        <Textarea id="cp-desc" rows={2} {...form.register("description")} />
      </Field>

      <fieldset className="space-y-3">
        <legend className="text-sm font-medium">Audience</legend>
        <p className="text-xs text-foreground-light">
          Always qualified, compliance-eligible leads with an eligible contact. A business is in at most one active sequence.
        </p>
        <Field>
          <FieldLabel>States (none = all)</FieldLabel>
          <Controller
            control={form.control}
            name="states"
            render={({ field }) => (
              <MultiToggle options={AU_STATES.map((s) => [s.code, s.code] as const)} value={field.value ?? []} onChange={field.onChange} />
            )}
          />
        </Field>
        <Field>
          <FieldLabel>Industries (none = all)</FieldLabel>
          <Controller
            control={form.control}
            name="industryKeys"
            render={({ field }) => (
              <MultiToggle options={INDUSTRIES.map((i) => [i.key, i.name] as const)} value={field.value ?? []} onChange={field.onChange} />
            )}
          />
        </Field>
        <Field data-invalid={Boolean(errors.minScore)} className="max-w-48">
          <FieldLabel htmlFor="cp-score">Minimum score (optional)</FieldLabel>
          <Input id="cp-score" inputMode="numeric" {...form.register("minScore")} />
          <FieldError errors={[errors.minScore]} />
        </Field>
      </fieldset>

      <fieldset className="space-y-3">
        <legend className="text-sm font-medium">Sequence (at most 5 steps)</legend>
        <p className="text-xs text-foreground-light">
          Step 1 uses an approved initial-outreach version; later steps use approved follow-ups. Follow-ups wait business days (Monday to
          Friday, skipping public holidays when the campaign does) in the recipient&apos;s time zone, then go out in the next sending
          window. Recommended: 3 business days, then 7. Any reply, unsubscribe, bounce or complaint stops the sequence.
        </p>
        {steps.fields.map((s, i) => (
          <div key={s.id} className="grid items-end gap-3 sm:grid-cols-[1fr_8rem_auto]">
            <Field data-invalid={Boolean(errors.steps?.[i]?.templateVersionId)}>
              <FieldLabel htmlFor={`st-${i}`}>Step {i + 1}</FieldLabel>
              <Controller
                control={form.control}
                name={`steps.${i}.templateVersionId`}
                render={({ field }) => (
                  <Select value={field.value || undefined} onValueChange={field.onChange}>
                    <SelectTrigger id={`st-${i}`} className="w-full">
                      <SelectValue placeholder="Choose an approved version" />
                    </SelectTrigger>
                    <SelectContent>
                      {options.versions
                        .filter((v) => v.category === (i === 0 ? "initial_outreach" : "follow_up"))
                        .map((v) => (
                          <SelectItem key={v.id} value={v.id}>
                            {v.label}
                          </SelectItem>
                        ))}
                    </SelectContent>
                  </Select>
                )}
              />
              <FieldError errors={[errors.steps?.[i]?.templateVersionId]} />
            </Field>
            <Field data-invalid={Boolean(errors.steps?.[i]?.delayDays)}>
              <FieldLabel htmlFor={`sd-${i}`}>{i === 0 ? "Sent first" : "Business days after"}</FieldLabel>
              <Input id={`sd-${i}`} inputMode="numeric" disabled={i === 0} {...form.register(`steps.${i}.delayDays`)} />
              <FieldError errors={[errors.steps?.[i]?.delayDays]} />
            </Field>
            <Button type="button" variant="ghost" size="icon" aria-label={`Remove step ${i + 1}`} onClick={() => steps.remove(i)}>
              <Trash2Icon />
            </Button>
          </div>
        ))}
        <FieldError errors={[errors.steps?.root, errors.steps as { message?: string } | undefined]} />
        {steps.fields.length < 5 ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => steps.append({ templateVersionId: "", delayDays: steps.fields.length === 0 ? 0 : steps.fields.length === 1 ? 3 : 7 })}
          >
            <PlusIcon /> Add step
          </Button>
        ) : null}
      </fieldset>

      <fieldset className="grid gap-4 md:grid-cols-3">
        <legend className="mb-2 text-sm font-medium">Limits and budget</legend>
        <Field data-invalid={Boolean(errors.dailySendLimit)}>
          <FieldLabel htmlFor="cp-daily">Emails per day</FieldLabel>
          <Input id="cp-daily" inputMode="numeric" {...form.register("dailySendLimit")} />
          <FieldError errors={[errors.dailySendLimit]} />
        </Field>
        <Field data-invalid={Boolean(errors.maxRecipients)}>
          <FieldLabel htmlFor="cp-max">Most businesses</FieldLabel>
          <Input id="cp-max" inputMode="numeric" {...form.register("maxRecipients")} />
          <FieldError errors={[errors.maxRecipients]} />
        </Field>
        <Field data-invalid={Boolean(errors.budgetAud)}>
          <FieldLabel htmlFor="cp-budget">Sending budget (AUD)</FieldLabel>
          <Input id="cp-budget" inputMode="decimal" {...form.register("budgetAud")} />
          <FieldDescription>Sending pauses at the budget; it is never raised automatically.</FieldDescription>
          <FieldError errors={[errors.budgetAud]} />
        </Field>
      </fieldset>

      <fieldset className="space-y-3">
        <legend className="text-sm font-medium">Sending window (the recipient&apos;s local time)</legend>
        <div className="grid max-w-md grid-cols-2 gap-3">
          <Field data-invalid={Boolean(errors.windowStart)}>
            <FieldLabel htmlFor="cp-ws">From hour</FieldLabel>
            <Input id="cp-ws" inputMode="numeric" {...form.register("windowStart")} />
          </Field>
          <Field data-invalid={Boolean(errors.windowEnd)}>
            <FieldLabel htmlFor="cp-we">Until hour</FieldLabel>
            <Input id="cp-we" inputMode="numeric" {...form.register("windowEnd")} />
            <FieldError errors={[errors.windowEnd]} />
          </Field>
        </div>
        <Controller
          control={form.control}
          name="sendDays"
          render={({ field }) => (
            <MultiToggle options={DAYS} value={(field.value ?? []).map(Number)} onChange={field.onChange} />
          )}
        />
        <FieldError errors={[errors.sendDays as { message?: string } | undefined]} />
        <Controller
          control={form.control}
          name="skipPublicHolidays"
          render={({ field }) => (
            <Field orientation="horizontal">
              <Switch id="cp-holidays" checked={field.value ?? true} onCheckedChange={field.onChange} />
              <FieldLabel htmlFor="cp-holidays">Skip public holidays in the recipient&apos;s state</FieldLabel>
            </Field>
          )}
        />
        <FieldDescription>National days and the recipient&apos;s state days, as listed under Administration, Email.</FieldDescription>
      </fieldset>

      <Field orientation="horizontal">
        <Checkbox id="cp-ack" checked disabled />
        <FieldLabel htmlFor="cp-ack" className="font-normal text-foreground-light">
          Saving does not send anything. A campaign needs an administrator&apos;s approval before its first activation.
        </FieldLabel>
      </Field>
      <Button type="submit" disabled={form.formState.isSubmitting}>
        <SaveIcon /> {form.formState.isSubmitting ? "Saving…" : "Save campaign"}
      </Button>
    </form>
  );
}
