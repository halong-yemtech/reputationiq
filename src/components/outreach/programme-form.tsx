"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { FlaskConicalIcon, RouteIcon, SaveIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Controller, useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import type { ProgrammePreview } from "@/lib/data/queries";
import { AU_STATES, INDUSTRIES } from "@/lib/discovery/reference";
import { skipReasonLabel } from "@/lib/email/programme";
import { businessDaysLabel, businessDaysToCeiling, RAMP_LEVELS } from "@/lib/email/ramp";
import { outreachProgrammeFormSchema, type OutreachProgrammeFormValues } from "@/lib/validation/schemas";
import { previewOutreachProgramme, saveOutreachProgramme } from "@/server/actions/outreach";
import { MultiToggle } from "./campaign-form";

export interface ProgrammeFormOptions {
  identities: { id: string; label: string; status: string }[];
  /** Initial-outreach templates with an approved version; the programme follows the newest one. */
  templates: { id: string; name: string; latestVersion: number }[];
}

const n = (v: number) => v.toLocaleString("en-AU");

/**
 * A programme: every business on the list, one email per cycle, at a volume that rises only while
 * delivery stays healthy (docs/OUTREACH_PROGRAMME.md). Saved as a draft; it needs the usual
 * two-person approval, and it only ever sends to the test inbox for now.
 */
export function ProgrammeForm({
  organisationId,
  campaignId,
  initial,
  options,
}: {
  organisationId: string;
  campaignId?: string;
  initial: Omit<OutreachProgrammeFormValues, "organisationId" | "campaignId">;
  options: ProgrammeFormOptions;
}) {
  const router = useRouter();
  const form = useForm<OutreachProgrammeFormValues>({
    resolver: zodResolver(outreachProgrammeFormSchema),
    defaultValues: { organisationId, campaignId, ...initial },
  });
  const errors = form.formState.errors;
  const [plan, setPlan] = useState<ProgrammePreview | null>(null);
  const [planning, startPlanning] = useTransition();

  const submit = form.handleSubmit(async (values) => {
    const r = await saveOutreachProgramme(values);
    if (r.ok) {
      toast.success(campaignId ? "Programme saved." : "Programme created as a draft.");
      router.push(`/email/campaigns/${r.data}`);
    } else {
      toast.error(r.error);
      for (const [k, msgs] of Object.entries(r.fieldErrors ?? {})) form.setError(k as never, { message: msgs[0] });
    }
  });

  const runPlanner = () =>
    startPlanning(async () => {
      const v = form.getValues();
      const r = await previewOutreachProgramme({
        organisationId,
        sendingIdentityId: v.sendingIdentityId || undefined,
        states: v.states ?? [],
        industryKeys: v.industryKeys ?? [],
        ceiling: v.ceiling,
      });
      if (r.ok) setPlan(r.data);
      else toast.error(r.error);
    });

  const ceiling = Number(useWatch({ control: form.control, name: "ceiling" })) || 0;
  const skipped = plan ? plan.audience - plan.eligible : 0;

  return (
    <form onSubmit={submit} className="space-y-6">
      <Alert>
        <FlaskConicalIcon />
        <AlertTitle>Test programme</AlertTitle>
        <AlertDescription>
          Every email goes to the test inbox set under Settings, Email, never to a business. With &ldquo;Send real email to the test
          inbox&rdquo; on, at most 20 a day are really sent and the rest are simulated. Real sending needs a legal-basis decision and
          the go-live gates in the outreach programme document.
        </AlertDescription>
      </Alert>

      <div className="grid gap-4 md:grid-cols-2">
        <Field data-invalid={Boolean(errors.name)}>
          <FieldLabel htmlFor="pg-name">Name</FieldLabel>
          <Input id="pg-name" {...form.register("name")} />
          <FieldError errors={[errors.name]} />
        </Field>
        <Field data-invalid={Boolean(errors.sendingIdentityId)}>
          <FieldLabel htmlFor="pg-identity">Sending identity</FieldLabel>
          <Controller
            control={form.control}
            name="sendingIdentityId"
            render={({ field }) => (
              <Select value={field.value || undefined} onValueChange={field.onChange}>
                <SelectTrigger id="pg-identity" className="w-full">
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
        <FieldLabel htmlFor="pg-desc">Description (optional)</FieldLabel>
        <Textarea id="pg-desc" rows={2} {...form.register("description")} />
      </Field>

      <Field data-invalid={Boolean(errors.templateId)}>
        <FieldLabel htmlFor="pg-template">Template</FieldLabel>
        <Controller
          control={form.control}
          name="templateId"
          render={({ field }) => (
            <Select value={field.value || undefined} onValueChange={field.onChange}>
              <SelectTrigger id="pg-template" className="w-full">
                <SelectValue placeholder="Choose an initial-outreach template" />
              </SelectTrigger>
              <SelectContent>
                {options.templates.map((t) => (
                  <SelectItem key={t.id} value={t.id}>
                    {t.name} · now v{t.latestVersion}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        />
        <FieldDescription>
          Each email uses the newest approved version of this template when it is created. Approving a new version needs no new
          approval of the programme; choosing another template does.
        </FieldDescription>
        <FieldError errors={[errors.templateId]} />
      </Field>

      <fieldset className="space-y-3">
        <legend className="text-sm font-medium">Audience</legend>
        <p className="text-xs text-foreground-light">
          Every active business, narrowed by state and industry if you choose. Skipped: no usable address, suppressed addresses,
          law firms, major enterprises, government, education and chains (the exclusion rules), and anyone who ever replied or
          ordered.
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
      </fieldset>

      <fieldset className="grid gap-4 md:grid-cols-2">
        <legend className="mb-2 text-sm font-medium">Volume and budget</legend>
        <Field data-invalid={Boolean(errors.ceiling)}>
          <FieldLabel htmlFor="pg-ceiling">Ceiling (emails a day)</FieldLabel>
          <Input id="pg-ceiling" inputMode="numeric" {...form.register("ceiling")} />
          <FieldDescription>
            Starts at {RAMP_LEVELS[0]} a day and rises one step every 3 healthy business days
            {ceiling > 0 ? `; reaches ${n(Math.min(ceiling, RAMP_LEVELS[RAMP_LEVELS.length - 1]!))} after about ${businessDaysToCeiling(ceiling)} business days` : ""}.
          </FieldDescription>
          <FieldError errors={[errors.ceiling]} />
        </Field>
        <Field data-invalid={Boolean(errors.budgetAud)}>
          <FieldLabel htmlFor="pg-budget">Budget per cycle (AUD)</FieldLabel>
          <Input id="pg-budget" inputMode="decimal" {...form.register("budgetAud")} />
          <FieldDescription>The cost of one cycle&apos;s email. Sending pauses at the budget; it is never raised automatically.</FieldDescription>
          <FieldError errors={[errors.budgetAud]} />
        </Field>
      </fieldset>

      <Controller
        control={form.control}
        name="skipPublicHolidays"
        render={({ field }) => (
          <Field orientation="horizontal">
            <Switch id="pg-holidays" checked={field.value ?? true} onCheckedChange={field.onChange} />
            <FieldLabel htmlFor="pg-holidays">Skip public holidays in the business&apos;s state</FieldLabel>
          </Field>
        )}
      />
      <p className="text-xs text-foreground-light">
        Sent Monday to Friday, 9 am to 5 pm in each business&apos;s own time zone, in hourly batches of an eighth of the day&apos;s cap.
      </p>

      <section className="space-y-3 rounded-lg border bg-surface-100 p-4" aria-labelledby="pg-plan">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 id="pg-plan" className="text-sm font-semibold text-heading">
              Planner
            </h3>
            <p className="text-xs text-foreground-lighter">Who this audience reaches today and how long one cycle takes at the ramp.</p>
          </div>
          <Button type="button" variant="outline" loading={planning} onClick={runPlanner}>
            <RouteIcon /> {plan ? "Update plan" : "Plan the cycle"}
          </Button>
        </div>
        {plan ? (
          <>
            <StatCardGrid>
              <StatCard label="Audience" value={n(plan.audience)} hint="Active businesses" />
              <StatCard label="To be emailed" value={n(plan.eligible)} hint="One email each per cycle" />
              <StatCard label="Skipped" value={n(skipped)} hint="By the reasons below" />
              <StatCard
                label="One cycle"
                value={businessDaysLabel(plan.projected_business_days)}
                hint={`${n(plan.projected_business_days)} business days at the ramp`}
              />
            </StatCardGrid>
            {plan.skipped.length > 0 ? (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Skipped because</TableHead>
                    <TableHead className="text-right">Businesses</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {plan.skipped.map((s) => (
                    <TableRow key={s.reason}>
                      <TableCell>{skipReasonLabel(s.reason)}</TableCell>
                      <TableCell className="text-right tabular-nums">{n(s.count)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            ) : null}
            <p className="text-xs text-foreground-lighter">
              The first day&apos;s cap is {n(plan.first_day_cap)}. The projection assumes healthy delivery; the ramp holds or steps down
              when bounces or complaints rise.
            </p>
          </>
        ) : null}
      </section>

      <Button type="submit" loading={form.formState.isSubmitting}>
        <SaveIcon /> Save programme
      </Button>
    </form>
  );
}
