"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import {
  CalculatorIcon,
  CalendarClockIcon,
  CircleAlertIcon,
  FilterIcon,
  MapPinnedIcon,
  PlusIcon,
  RadarIcon,
  SaveIcon,
  StarIcon,
  type LucideIcon,
} from "lucide-react";
import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { Controller, useForm, useWatch, type FieldPath } from "react-hook-form";
import { toast } from "sonner";
import type { z } from "zod";
import { humanise } from "@/components/common/status-badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import type { CampaignRow, ProviderConfigRow } from "@/lib/data/queries";
import { MAX_SEGMENTS } from "@/lib/discovery/criteria";
import { AU_STATES, INDUSTRIES } from "@/lib/discovery/reference";
import { audToMicros, formatAudMicros, microsToAudInput } from "@/lib/money";
import { campaignFormSchema, SCHEDULE_MODES } from "@/lib/validation/schemas";
import { saveCampaign } from "@/server/actions/discovery";

type CampaignInput = z.input<typeof campaignFormSchema>;
const NONE = "none";

const SCHEDULE_HELP: Record<(typeof SCHEDULE_MODES)[number], string> = {
  on_demand: "Runs only when someone presses Run now.",
  scheduled: "Runs every interval (at least 60 minutes). Each run is incremental if enabled below.",
  continuous: "Starts the next run soon after the last one finishes (at least 15 minutes apart).",
};

function defaults(organisationId: string, campaign: CampaignRow | null, providers: ProviderConfigRow[]): CampaignInput {
  if (!campaign) {
    const primary = providers.find((p) => p.status === "approved") ?? providers[0];
    return {
      organisationId,
      name: "",
      description: "",
      providerConfigId: primary?.id ?? "",
      fallbackProviderConfigId: "",
      states: [],
      industryKeys: [],
      city: "",
      suburb: "",
      postcodes: "",
      keyword: "",
      categories: "",
      minRating: "",
      maxRating: "",
      minReviews: "",
      maxReviews: "",
      scheduleMode: "on_demand",
      scheduleIntervalMinutes: "",
      pageSize: "20",
      maxPagesPerSegment: "5",
      runBudgetAud: "10",
      incremental: true,
    };
  }
  const c = campaign.criteria;
  const text = (v: number | undefined) => (v === undefined ? "" : String(v));
  return {
    organisationId,
    campaignId: campaign.id,
    name: campaign.name,
    description: campaign.description ?? "",
    providerConfigId: campaign.provider_config_id,
    fallbackProviderConfigId: campaign.fallback_provider_config_id ?? "",
    states: c.states,
    industryKeys: c.industry_keys,
    city: c.city ?? "",
    suburb: c.suburb ?? "",
    postcodes: (c.postcodes ?? []).join(", "),
    keyword: c.keyword ?? "",
    categories: (c.categories ?? []).join(", "),
    minRating: text(c.min_rating),
    maxRating: text(c.max_rating),
    minReviews: text(c.min_reviews),
    maxReviews: text(c.max_reviews),
    scheduleMode: campaign.schedule_mode,
    scheduleIntervalMinutes: campaign.schedule_interval_minutes ? String(campaign.schedule_interval_minutes) : "",
    pageSize: String(campaign.page_size),
    maxPagesPerSegment: String(campaign.max_pages_per_segment),
    runBudgetAud: microsToAudInput(campaign.run_budget_micros),
    incremental: campaign.incremental,
  };
}

function SectionTitle({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <CardTitle className="flex items-center gap-2">
      <Icon className="size-4 text-foreground-lighter" aria-hidden />
      {children}
    </CardTitle>
  );
}

function CheckboxGrid({
  legend,
  description,
  options,
  value,
  onChange,
  error,
  idPrefix,
}: {
  legend: string;
  description: string;
  options: readonly { value: string; label: string; hint?: string }[];
  value: string[];
  onChange: (next: string[]) => void;
  error?: { message?: string };
  idPrefix: string;
}) {
  const toggle = (option: string, checked: boolean) =>
    onChange(checked ? [...value, option] : value.filter((v) => v !== option));
  return (
    <FieldSet data-invalid={Boolean(error)}>
      <FieldLegend variant="label">{legend}</FieldLegend>
      <FieldDescription>{description}</FieldDescription>
      <div data-slot="checkbox-group" className="grid gap-x-4 gap-y-2 sm:grid-cols-2 lg:grid-cols-3">
        {options.map((o) => (
          <Field key={o.value} orientation="horizontal">
            <Checkbox
              id={`${idPrefix}-${o.value}`}
              checked={value.includes(o.value)}
              onCheckedChange={(checked) => toggle(o.value, checked === true)}
              aria-invalid={Boolean(error)}
            />
            <FieldLabel htmlFor={`${idPrefix}-${o.value}`} className="font-normal" title={o.hint}>
              {o.label}
            </FieldLabel>
          </Field>
        ))}
      </div>
      <FieldError errors={[error]} />
    </FieldSet>
  );
}

export function CampaignForm({
  organisationId,
  campaign,
  providers,
  searchCostMicros,
}: {
  organisationId: string;
  campaign: CampaignRow | null;
  providers: ProviderConfigRow[];
  /** Cost of one search page per provider id, from its search_businesses capability. */
  searchCostMicros: Record<string, number>;
}) {
  const router = useRouter();
  const form = useForm<CampaignInput>({
    resolver: zodResolver(campaignFormSchema),
    defaultValues: defaults(organisationId, campaign, providers),
  });
  const errors = form.formState.errors;
  const [states, industries, maxPages, providerId, scheduleMode, budget] = useWatch({
    control: form.control,
    name: ["states", "industryKeys", "maxPagesPerSegment", "providerConfigId", "scheduleMode", "runBudgetAud"],
  });

  const segments = new Set(states).size * new Set(industries).size;
  const pages = /^\d+$/.test(maxPages) ? segments * Number(maxPages) : null;
  const pageCost = searchCostMicros[providerId] ?? null;
  const ceiling = pages !== null && pageCost !== null ? pages * pageCost : null;
  const budgetMicros = audToMicros(budget);

  const submit = form.handleSubmit(async (values) => {
    const result = await saveCampaign(values);
    if (result.ok) {
      toast.success(campaign ? "Campaign saved." : "Campaign created as a draft. Activate it to run.");
      router.push(`/discovery/${result.data}`);
      return;
    }
    const entries = Object.entries(result.fieldErrors ?? {});
    for (const [key, messages] of entries) {
      if (key in form.getValues()) form.setError(key as FieldPath<CampaignInput>, { message: messages[0] });
    }
    form.setError("root", { message: result.fieldErrors?.form?.[0] ?? result.error });
  });

  // A file source records imported data and is never called.
  const providerOptions = providers.filter((p) => p.status !== "retired" && p.kind !== "file");
  const reg = (name: FieldPath<CampaignInput>) => ({ ...form.register(name), "aria-invalid": Boolean(form.getFieldState(name).error) });

  return (
    <form onSubmit={submit} className="space-y-6">
      {errors.root ? (
        <Alert variant="destructive">
          <CircleAlertIcon />
          <AlertTitle>Not saved</AlertTitle>
          <AlertDescription>{errors.root.message}</AlertDescription>
        </Alert>
      ) : null}

      <Card>
        <CardHeader>
          <SectionTitle icon={RadarIcon}>Campaign</SectionTitle>
          <CardDescription>New campaigns start as drafts and run only after they are activated.</CardDescription>
        </CardHeader>
        <CardContent>
          <FieldGroup>
            <Field data-invalid={Boolean(errors.name)}>
              <FieldLabel htmlFor="name">Name</FieldLabel>
              <Input id="name" {...reg("name")} />
              <FieldError errors={[errors.name]} />
            </Field>
            <Field data-invalid={Boolean(errors.description)}>
              <FieldLabel htmlFor="description">Description (optional)</FieldLabel>
              <Textarea id="description" rows={2} {...reg("description")} />
              <FieldError errors={[errors.description]} />
            </Field>
            <div className="grid gap-5 md:grid-cols-2">
              <Field data-invalid={Boolean(errors.providerConfigId)}>
                <FieldLabel htmlFor="provider">Data provider</FieldLabel>
                <Controller
                  control={form.control}
                  name="providerConfigId"
                  render={({ field }) => (
                    <Select value={field.value} onValueChange={field.onChange}>
                      <SelectTrigger id="provider" aria-invalid={Boolean(errors.providerConfigId)}>
                        <SelectValue placeholder="Choose a provider" />
                      </SelectTrigger>
                      <SelectContent>
                        {providerOptions.map((p) => (
                          <SelectItem key={p.id} value={p.id}>
                            {p.name} ({humanise(p.status)}
                            {p.kind === "mock" ? ", simulated" : ""})
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                />
                <FieldDescription>Only approved providers can run.</FieldDescription>
                <FieldError errors={[errors.providerConfigId]} />
              </Field>
              <Field data-invalid={Boolean(errors.fallbackProviderConfigId)}>
                <FieldLabel htmlFor="fallback">Fallback provider (optional)</FieldLabel>
                <Controller
                  control={form.control}
                  name="fallbackProviderConfigId"
                  render={({ field }) => (
                    <Select value={field.value || NONE} onValueChange={(v) => field.onChange(v === NONE ? "" : v)}>
                      <SelectTrigger id="fallback" aria-invalid={Boolean(errors.fallbackProviderConfigId)}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={NONE}>No fallback</SelectItem>
                        {providerOptions.map((p) => (
                          <SelectItem key={p.id} value={p.id}>
                            {p.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                />
                <FieldDescription>Used when the primary provider is down or its circuit is open.</FieldDescription>
                <FieldError errors={[errors.fallbackProviderConfigId]} />
              </Field>
            </div>
          </FieldGroup>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <SectionTitle icon={MapPinnedIcon}>Where and what</SectionTitle>
          <CardDescription>
            Each state and industry pair is one segment, swept separately with its own page checkpoint (at most{" "}
            {MAX_SEGMENTS} segments).
          </CardDescription>
        </CardHeader>
        <CardContent>
          <FieldGroup>
            <Controller
              control={form.control}
              name="states"
              render={({ field }) => (
                <CheckboxGrid
                  legend="States and territories"
                  description="Choose one state to target a city or suburb."
                  idPrefix="state"
                  options={AU_STATES.map((s) => ({ value: s.code, label: `${s.name} (${s.code})` }))}
                  value={field.value}
                  onChange={field.onChange}
                  error={errors.states}
                />
              )}
            />
            <Controller
              control={form.control}
              name="industryKeys"
              render={({ field }) => (
                <CheckboxGrid
                  legend="Industries"
                  description="Industries map to provider categories."
                  idPrefix="industry"
                  options={INDUSTRIES.map((i) => ({ value: i.key, label: i.name, hint: i.description }))}
                  value={field.value}
                  onChange={field.onChange}
                  error={errors.industryKeys}
                />
              )}
            />
            <div className="grid gap-5 md:grid-cols-3">
              <Field data-invalid={Boolean(errors.city)}>
                <FieldLabel htmlFor="city">City (optional)</FieldLabel>
                <Input id="city" {...reg("city")} />
                <FieldError errors={[errors.city]} />
              </Field>
              <Field data-invalid={Boolean(errors.suburb)}>
                <FieldLabel htmlFor="suburb">Suburb (optional)</FieldLabel>
                <Input id="suburb" {...reg("suburb")} />
                <FieldError errors={[errors.suburb]} />
              </Field>
              <Field data-invalid={Boolean(errors.postcodes)}>
                <FieldLabel htmlFor="postcodes">Postcodes (optional)</FieldLabel>
                <Input id="postcodes" placeholder="2000, 2010" {...reg("postcodes")} />
                <FieldError errors={[errors.postcodes]} />
              </Field>
              <Field data-invalid={Boolean(errors.keyword)}>
                <FieldLabel htmlFor="keyword">Keyword (optional)</FieldLabel>
                <Input id="keyword" {...reg("keyword")} />
                <FieldError errors={[errors.keyword]} />
              </Field>
              <Field data-invalid={Boolean(errors.categories)} className="md:col-span-2">
                <FieldLabel htmlFor="categories">Provider categories (optional)</FieldLabel>
                <Input id="categories" placeholder="emergency plumber, hot water" {...reg("categories")} />
                <FieldDescription>Comma-separated. Narrows results within the chosen industries.</FieldDescription>
                <FieldError errors={[errors.categories]} />
              </Field>
            </div>
          </FieldGroup>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <SectionTitle icon={FilterIcon}>Filters</SectionTitle>
          <CardDescription>
            Businesses outside these ranges are counted as filtered and not stored. Leave blank for no limit.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="grid gap-5 md:grid-cols-4">
            <Field data-invalid={Boolean(errors.minRating)}>
              <FieldLabel htmlFor="minRating">
                <StarIcon className="size-3.5 text-foreground-lighter" aria-hidden />
                Minimum rating
              </FieldLabel>
              <Input id="minRating" inputMode="decimal" placeholder="1" {...reg("minRating")} />
              <FieldError errors={[errors.minRating]} />
            </Field>
            <Field data-invalid={Boolean(errors.maxRating)}>
              <FieldLabel htmlFor="maxRating">
                <StarIcon className="size-3.5 text-foreground-lighter" aria-hidden />
                Maximum rating
              </FieldLabel>
              <Input id="maxRating" inputMode="decimal" placeholder="5" {...reg("maxRating")} />
              <FieldError errors={[errors.maxRating]} />
            </Field>
            <Field data-invalid={Boolean(errors.minReviews)}>
              <FieldLabel htmlFor="minReviews">Minimum reviews</FieldLabel>
              <Input id="minReviews" inputMode="numeric" {...reg("minReviews")} />
              <FieldError errors={[errors.minReviews]} />
            </Field>
            <Field data-invalid={Boolean(errors.maxReviews)}>
              <FieldLabel htmlFor="maxReviews">Maximum reviews</FieldLabel>
              <Input id="maxReviews" inputMode="numeric" {...reg("maxReviews")} />
              <FieldError errors={[errors.maxReviews]} />
            </Field>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <SectionTitle icon={CalendarClockIcon}>Schedule and cost controls</SectionTitle>
          <CardDescription>
            A run pauses when its budget is reached. Budgets are never raised automatically; resuming with more budget
            is a recorded staff decision.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <FieldGroup>
            <div className="grid gap-5 md:grid-cols-2">
              <Field data-invalid={Boolean(errors.scheduleMode)}>
                <FieldLabel htmlFor="scheduleMode">Schedule</FieldLabel>
                <Controller
                  control={form.control}
                  name="scheduleMode"
                  render={({ field }) => (
                    <Select value={field.value} onValueChange={field.onChange}>
                      <SelectTrigger id="scheduleMode">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {SCHEDULE_MODES.map((m) => (
                          <SelectItem key={m} value={m}>
                            {humanise(m)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                />
                <FieldDescription>{SCHEDULE_HELP[scheduleMode]}</FieldDescription>
              </Field>
              {scheduleMode !== "on_demand" ? (
                <Field data-invalid={Boolean(errors.scheduleIntervalMinutes)}>
                  <FieldLabel htmlFor="interval">Interval (minutes)</FieldLabel>
                  <Input id="interval" inputMode="numeric" {...reg("scheduleIntervalMinutes")} />
                  <FieldError errors={[errors.scheduleIntervalMinutes]} />
                </Field>
              ) : null}
            </div>
            <div className="grid gap-5 md:grid-cols-3">
              <Field data-invalid={Boolean(errors.pageSize)}>
                <FieldLabel htmlFor="pageSize">Results per page</FieldLabel>
                <Input id="pageSize" inputMode="numeric" {...reg("pageSize")} />
                <FieldError errors={[errors.pageSize]} />
              </Field>
              <Field data-invalid={Boolean(errors.maxPagesPerSegment)}>
                <FieldLabel htmlFor="maxPages">Pages per segment</FieldLabel>
                <Input id="maxPages" inputMode="numeric" {...reg("maxPagesPerSegment")} />
                <FieldError errors={[errors.maxPagesPerSegment]} />
              </Field>
              <Field data-invalid={Boolean(errors.runBudgetAud)}>
                <FieldLabel htmlFor="budget">Budget per run (AUD)</FieldLabel>
                <Input id="budget" inputMode="decimal" {...reg("runBudgetAud")} />
                <FieldError errors={[errors.runBudgetAud]} />
              </Field>
            </div>
            <Field orientation="horizontal">
              <Controller
                control={form.control}
                name="incremental"
                render={({ field }) => (
                  <Switch id="incremental" checked={field.value} onCheckedChange={field.onChange} />
                )}
              />
              <FieldLabel htmlFor="incremental">Incremental: continue from where the last run stopped</FieldLabel>
            </Field>
            <p
              className="flex items-start gap-2 rounded-lg border bg-surface-100 px-3 py-2.5 text-sm text-foreground-light"
              aria-live="polite"
            >
              <CalculatorIcon className="mt-0.5 size-4 shrink-0 text-foreground-lighter" aria-hidden />
              <span>
                {segments === 0
                  ? "Choose states and industries to see the cost ceiling."
                  : `${segments} segment${segments === 1 ? "" : "s"}` +
                    (pages !== null ? ` × ${maxPages} pages = up to ${pages} search requests` : "") +
                    (ceiling !== null ? `, at most ${formatAudMicros(ceiling)} if every page is fetched` : "") +
                    (budgetMicros !== null ? `. Spending stops at the run budget of ${formatAudMicros(budgetMicros)}.` : ".")}
                {segments > MAX_SEGMENTS ? ` That is more than the ${MAX_SEGMENTS}-segment limit.` : ""}
              </span>
            </p>
          </FieldGroup>
        </CardContent>
      </Card>

      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={() => router.back()}>
          Cancel
        </Button>
        <Button type="submit" disabled={form.formState.isSubmitting}>
          {campaign ? <SaveIcon /> : <PlusIcon />}
          {form.formState.isSubmitting ? "Saving…" : campaign ? "Save campaign" : "Create campaign"}
        </Button>
      </div>
    </form>
  );
}
