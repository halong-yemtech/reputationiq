"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { ScanSearchIcon } from "lucide-react";
import { useState } from "react";
import { Controller, useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { INDUSTRIES } from "@/lib/discovery/reference";
import { formatAudMicros } from "@/lib/money";
import { startPlaceSweepSchema, type StartPlaceSweepValues } from "@/lib/validation/schemas";
import { startPlaceSweep } from "@/server/actions/place-sweeps";

type Kind = "ids" | "rated";

export interface SweepProviderChoice {
  id: string;
  name: string;
  isSynthetic: boolean;
  ids: { priceMicros: number | null; blocked: string | null };
  rated: { priceMicros: number | null; blocked: string | null };
}

export interface SweepAreaChoice {
  key: string;
  name: string;
}

/**
 * Boxes are split as the search goes, so the number of calls is not known
 * up front. A rough guide for a city-sized area: about 40 boxes per
 * industry, and up to two calls per box for the low-rated finder.
 */
const BOXES_PER_INDUSTRY = 40;
const CALLS_PER_BOX: Record<Kind, number> = { ids: 3, rated: 2 };
const HEADROOM = 1.2;

function suggestedBudget(kind: Kind, industries: number, priceMicros: number | null): string {
  const micros = Math.ceil(industries * BOXES_PER_INDUSTRY * CALLS_PER_BOX[kind] * (priceMicros ?? 0) * HEADROOM);
  return (Math.max(10_000, Math.ceil(micros / 10_000) * 10_000) / 1_000_000).toFixed(2);
}

const KIND_LABELS: Record<Kind, string> = {
  ids: "Every place (place IDs only)",
  rated: "Low-rated places",
};

/** Start a place-ID sweep or a low-rated search (discovery.manage). */
export function StartSweepDialog({
  organisationId,
  providers,
  areas,
  disabledReason,
}: {
  organisationId: string;
  providers: SweepProviderChoice[];
  areas: SweepAreaChoice[];
  disabledReason: string | null;
}) {
  const [open, setOpen] = useState(false);
  const firstKind: Kind = providers.some((p) => !p.rated.blocked) ? "rated" : "ids";
  const first = providers.find((p) => !p[firstKind].blocked);
  const allIndustries = INDUSTRIES.map((i) => i.key);
  const defaults: StartPlaceSweepValues = {
    organisationId,
    providerConfigId: first?.id ?? "",
    kind: firstKind,
    areaKey: areas[0]?.key ?? "",
    industryKeys: allIndustries,
    maxRating: "3.9",
    budget: suggestedBudget(firstKind, allIndustries.length, first?.[firstKind].priceMicros ?? null),
  };
  const form = useForm<StartPlaceSweepValues>({ resolver: zodResolver(startPlaceSweepSchema), defaultValues: defaults });
  const errors = form.formState.errors;
  const [providerId, kind, industryKeys] = useWatch({ control: form.control, name: ["providerConfigId", "kind", "industryKeys"] });
  const provider = providers.find((p) => p.id === providerId);
  const option = provider ? provider[kind] : null;
  const industries = industryKeys?.length ?? 0;

  const refreshBudget = (next: { provider?: SweepProviderChoice; kind?: Kind; industries?: number } = {}) => {
    const p = next.provider ?? provider;
    const k = next.kind ?? kind;
    if (p) form.setValue("budget", suggestedBudget(k, next.industries ?? industries, p[k].priceMicros));
  };

  const submit = form.handleSubmit(async (values) => {
    const result = await startPlaceSweep(values);
    if (!result.ok) {
      const fe = result.fieldErrors ?? {};
      for (const key of ["providerConfigId", "kind", "areaKey", "industryKeys", "maxRating", "budget"] as const) {
        if (fe[key]?.[0]) form.setError(key, { message: fe[key][0] });
      }
      if (Object.keys(fe).length === 0) form.setError("budget", { message: result.error });
      return;
    }
    toast.success(`Sweep started: ${result.data.cells_total} starting boxes. Dense boxes are split as it goes.`);
    setOpen(false);
    form.reset(defaults);
  });

  const trigger = (
    <Button disabled={Boolean(disabledReason)} title={disabledReason ?? undefined}>
      <ScanSearchIcon /> Start sweep
    </Button>
  );
  if (disabledReason) return trigger;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) form.reset(defaults);
      }}
    >
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="sm:max-w-2xl">
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Sweep an area for places</DialogTitle>
            <DialogDescription>
              Searches the area box by box and keeps only place IDs. A low-rated search also keeps, for the licence&apos;s retention
              period, that a place matched the rating threshold on that day. Names, ratings and reviews are never stored; open a place
              to see them live.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field data-invalid={Boolean(errors.kind)}>
              <FieldLabel htmlFor="ps-kind">Search for</FieldLabel>
              <Controller
                control={form.control}
                name="kind"
                render={({ field }) => (
                  <Select
                    value={field.value}
                    onValueChange={(v) => {
                      const k = v as Kind;
                      field.onChange(k);
                      const p = provider && !provider[k].blocked ? provider : providers.find((x) => !x[k].blocked);
                      if (p && p.id !== providerId) form.setValue("providerConfigId", p.id);
                      refreshBudget({ provider: p, kind: k });
                    }}
                  >
                    <SelectTrigger id="ps-kind" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {(Object.keys(KIND_LABELS) as Kind[]).map((k) => (
                        <SelectItem key={k} value={k}>
                          {KIND_LABELS[k]}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              />
              <FieldError errors={[errors.kind]} />
            </Field>
            <Field data-invalid={Boolean(errors.providerConfigId)}>
              <FieldLabel htmlFor="ps-provider">Provider</FieldLabel>
              <Controller
                control={form.control}
                name="providerConfigId"
                render={({ field }) => (
                  <Select
                    value={field.value}
                    onValueChange={(v) => {
                      field.onChange(v);
                      refreshBudget({ provider: providers.find((p) => p.id === v) });
                    }}
                  >
                    <SelectTrigger id="ps-provider" className="w-full">
                      <SelectValue placeholder="Choose a provider" />
                    </SelectTrigger>
                    <SelectContent>
                      {providers.map((p) => (
                        <SelectItem key={p.id} value={p.id} disabled={Boolean(p[kind].blocked)}>
                          {p.name}
                          {p.isSynthetic ? " (test data)" : ""}
                          {p[kind].blocked ? `: ${p[kind].blocked}` : ""}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              />
              <FieldError errors={[errors.providerConfigId]} />
            </Field>
            <Field data-invalid={Boolean(errors.areaKey)}>
              <FieldLabel htmlFor="ps-area">Area</FieldLabel>
              <Controller
                control={form.control}
                name="areaKey"
                render={({ field }) => (
                  <Select value={field.value} onValueChange={field.onChange}>
                    <SelectTrigger id="ps-area" className="w-full">
                      <SelectValue placeholder="Choose an area" />
                    </SelectTrigger>
                    <SelectContent>
                      {areas.map((a) => (
                        <SelectItem key={a.key} value={a.key}>
                          {a.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              />
              <FieldError errors={[errors.areaKey]} />
            </Field>
            {kind === "rated" ? (
              <Field data-invalid={Boolean(errors.maxRating)}>
                <FieldLabel htmlFor="ps-rating">Rated at or below</FieldLabel>
                <Input id="ps-rating" inputMode="decimal" {...form.register("maxRating")} />
                <FieldDescription>Places with no rating are never included.</FieldDescription>
                <FieldError errors={[errors.maxRating]} />
              </Field>
            ) : null}
            <Field data-invalid={Boolean(errors.budget)} className={kind === "rated" ? "sm:col-span-2" : undefined}>
              <FieldLabel htmlFor="ps-budget">Budget (A$)</FieldLabel>
              <Input id="ps-budget" inputMode="decimal" {...form.register("budget")} />
              <FieldDescription>
                {option?.priceMicros === 0
                  ? "These calls are free at list price; the budget still caps the run."
                  : `About ${industries * BOXES_PER_INDUSTRY} boxes × up to ${CALLS_PER_BOX[kind]} calls × ${formatAudMicros(option?.priceMicros ?? 0)}. The run stops when the budget is spent.`}
              </FieldDescription>
              <FieldError errors={[errors.budget]} />
            </Field>
          </div>

          <FieldSet data-invalid={Boolean(errors.industryKeys)}>
            <div className="flex items-center justify-between gap-2">
              <FieldLegend variant="label">Industries</FieldLegend>
              <div className="flex gap-1">
                {(["all", "none"] as const).map((which) => (
                  <Button
                    key={which}
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      const next = which === "all" ? allIndustries : [];
                      form.setValue("industryKeys", next, { shouldValidate: true });
                      refreshBudget({ industries: next.length });
                    }}
                  >
                    {which === "all" ? "All" : "None"}
                  </Button>
                ))}
              </div>
            </div>
            <Controller
              control={form.control}
              name="industryKeys"
              render={({ field }) => (
                <div className="grid max-h-56 gap-x-4 gap-y-2 overflow-y-auto sm:grid-cols-2">
                  {INDUSTRIES.map((i) => (
                    <Field key={i.key} orientation="horizontal">
                      <Checkbox
                        id={`ps-ind-${i.key}`}
                        checked={field.value.includes(i.key)}
                        onCheckedChange={(v) => {
                          const next = v === true ? [...field.value, i.key] : field.value.filter((k) => k !== i.key);
                          field.onChange(next);
                          refreshBudget({ industries: next.length });
                        }}
                      />
                      <FieldLabel htmlFor={`ps-ind-${i.key}`} className="font-normal">
                        {i.name}
                      </FieldLabel>
                    </Field>
                  ))}
                </div>
              )}
            />
            <FieldError errors={[errors.industryKeys]} />
          </FieldSet>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={form.formState.isSubmitting || !option || Boolean(option.blocked)}>
              {form.formState.isSubmitting ? "Starting…" : "Start sweep"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
