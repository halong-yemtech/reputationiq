"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { ChartColumnIcon } from "lucide-react";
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
import { CELLS_PER_INDUSTRY } from "@/lib/market/bands";
import { formatAudMicros } from "@/lib/money";
import { startMarketMapSchema, type StartMarketMapValues } from "@/lib/validation/schemas";
import { startMarketMapRun } from "@/server/actions/market-map";

export interface MarketProviderOption {
  id: string;
  name: string;
  isSynthetic: boolean;
  priceMicros: number;
  blocked: string | null;
}

export interface MarketAreaOption {
  key: string;
  name: string;
}

/** The headroom a suggested budget allows over the list price (retries, rounding). */
const HEADROOM = 1.2;

function suggestedBudget(cells: number, priceMicros: number): string {
  const micros = Math.ceil(cells * priceMicros * HEADROOM);
  // At least one cent, in dollars with two decimals.
  return (Math.max(10_000, Math.ceil(micros / 10_000) * 10_000) / 1_000_000).toFixed(2);
}

/** Start a counts-only market map run (discovery.manage). */
export function StartRunDialog({
  organisationId,
  providers,
  areas,
  disabledReason,
}: {
  organisationId: string;
  providers: MarketProviderOption[];
  areas: MarketAreaOption[];
  disabledReason: string | null;
}) {
  const [open, setOpen] = useState(false);
  const usable = providers.filter((p) => !p.blocked);
  const first = usable[0];
  const defaults: StartMarketMapValues = {
    organisationId,
    providerConfigId: first?.id ?? "",
    areaKeys: areas.slice(0, 1).map((a) => a.key),
    industryKeys: INDUSTRIES.map((i) => i.key),
    budget: first ? suggestedBudget(areas.slice(0, 1).length * INDUSTRIES.length * CELLS_PER_INDUSTRY, first.priceMicros) : "1.00",
    recount: false,
  };
  const form = useForm<StartMarketMapValues>({ resolver: zodResolver(startMarketMapSchema), defaultValues: defaults });
  const errors = form.formState.errors;
  const [providerId, areaKeys, industryKeys] = useWatch({ control: form.control, name: ["providerConfigId", "areaKeys", "industryKeys"] });
  const provider = providers.find((p) => p.id === providerId);
  const cells = (areaKeys?.length ?? 0) * (industryKeys?.length ?? 0) * CELLS_PER_INDUSTRY;
  const listPrice = provider ? cells * provider.priceMicros : 0;

  const refreshBudget = (nextProvider = provider, nextCells = cells) => {
    if (nextProvider) form.setValue("budget", suggestedBudget(nextCells, nextProvider.priceMicros));
  };

  const submit = form.handleSubmit(async (values) => {
    const result = await startMarketMapRun(values);
    if (!result.ok) {
      const fe = result.fieldErrors ?? {};
      for (const key of ["providerConfigId", "areaKeys", "industryKeys", "budget"] as const) {
        if (fe[key]?.[0]) form.setError(key, { message: fe[key][0] });
      }
      if (Object.keys(fe).length === 0) form.setError("budget", { message: result.error });
      return;
    }
    const r = result.data;
    toast.success(
      r.cells_pending === 0
        ? `All ${r.cells_total} counts are still fresh; nothing to fetch.`
        : `Counting ${r.cells_pending} of ${r.cells_total} cells (${r.cells_fresh} still fresh).`,
    );
    setOpen(false);
    form.reset(defaults);
  });

  const trigger = (
    <Button disabled={Boolean(disabledReason)} title={disabledReason ?? undefined}>
      <ChartColumnIcon /> Count listings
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
            <DialogTitle>Count listings by rating</DialogTitle>
            <DialogDescription>
              One request per area, industry and rating band returns a number of listings, never the listings themselves. Counts are
              kept only as long as the provider&apos;s licence allows.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field data-invalid={Boolean(errors.providerConfigId)}>
              <FieldLabel htmlFor="mm-provider">Provider</FieldLabel>
              <Controller
                control={form.control}
                name="providerConfigId"
                render={({ field }) => (
                  <Select
                    value={field.value}
                    onValueChange={(v) => {
                      field.onChange(v);
                      refreshBudget(providers.find((p) => p.id === v));
                    }}
                  >
                    <SelectTrigger id="mm-provider" className="w-full">
                      <SelectValue placeholder="Choose a provider" />
                    </SelectTrigger>
                    <SelectContent>
                      {providers.map((p) => (
                        <SelectItem key={p.id} value={p.id} disabled={Boolean(p.blocked)}>
                          {p.name}
                          {p.isSynthetic ? " (test data)" : ""}
                          {p.blocked ? `: ${p.blocked}` : ""}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              />
              <FieldError errors={[errors.providerConfigId]} />
            </Field>
            <Field data-invalid={Boolean(errors.budget)}>
              <FieldLabel htmlFor="mm-budget">Budget (A$)</FieldLabel>
              <Input id="mm-budget" inputMode="decimal" {...form.register("budget")} />
              <FieldDescription>
                {cells} cells × {formatAudMicros(provider?.priceMicros ?? 0)} = {formatAudMicros(listPrice)} at list price. The run stops
                when the budget is spent.
              </FieldDescription>
              <FieldError errors={[errors.budget]} />
            </Field>
          </div>

          <FieldSet data-invalid={Boolean(errors.areaKeys)}>
            <FieldLegend variant="label">Area</FieldLegend>
            <Controller
              control={form.control}
              name="areaKeys"
              render={({ field }) => (
                <div className="flex flex-wrap gap-x-6 gap-y-2">
                  {areas.map((a) => (
                    <Field key={a.key} orientation="horizontal" className="w-auto">
                      <Checkbox
                        id={`mm-area-${a.key}`}
                        checked={field.value.includes(a.key)}
                        onCheckedChange={(v) => {
                          const next = v === true ? [...field.value, a.key] : field.value.filter((k) => k !== a.key);
                          field.onChange(next);
                          refreshBudget(provider, next.length * (industryKeys?.length ?? 0) * CELLS_PER_INDUSTRY);
                        }}
                      />
                      <FieldLabel htmlFor={`mm-area-${a.key}`}>{a.name}</FieldLabel>
                    </Field>
                  ))}
                </div>
              )}
            />
            <FieldError errors={[errors.areaKeys]} />
          </FieldSet>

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
                      const next = which === "all" ? INDUSTRIES.map((i) => i.key) : [];
                      form.setValue("industryKeys", next, { shouldValidate: true });
                      refreshBudget(provider, (areaKeys?.length ?? 0) * next.length * CELLS_PER_INDUSTRY);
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
                        id={`mm-ind-${i.key}`}
                        checked={field.value.includes(i.key)}
                        onCheckedChange={(v) => {
                          const next = v === true ? [...field.value, i.key] : field.value.filter((k) => k !== i.key);
                          field.onChange(next);
                          refreshBudget(provider, (areaKeys?.length ?? 0) * next.length * CELLS_PER_INDUSTRY);
                        }}
                      />
                      <FieldLabel htmlFor={`mm-ind-${i.key}`} className="font-normal">
                        {i.name}
                      </FieldLabel>
                    </Field>
                  ))}
                </div>
              )}
            />
            <FieldError errors={[errors.industryKeys]} />
          </FieldSet>

          <Field orientation="horizontal">
            <Controller
              control={form.control}
              name="recount"
              render={({ field }) => <Checkbox id="mm-recount" checked={field.value} onCheckedChange={(v) => field.onChange(v === true)} />}
            />
            <FieldLabel htmlFor="mm-recount">Recount cells that are still fresh</FieldLabel>
          </Field>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={form.formState.isSubmitting || !provider || Boolean(provider.blocked)}>
              {form.formState.isSubmitting ? "Starting…" : "Start counting"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
