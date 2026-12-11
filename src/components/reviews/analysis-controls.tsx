"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { FileSearchIcon, RefreshCwIcon } from "lucide-react";
import { useState, useTransition } from "react";
import { Controller, useForm } from "react-hook-form";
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
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AU_STATES, INDUSTRIES } from "@/lib/discovery/reference";
import {
  REVIEW_ANALYSIS_BULK_MAX,
  requestReviewAnalysisBulkSchema,
  type RequestReviewAnalysisBulkValues,
} from "@/lib/validation/schemas";
import { requestReviewAnalysis, requestReviewAnalysisBulk } from "@/server/actions/reviews";

const OUTCOME_MESSAGES = {
  queued: "Review analysis queued. Results appear here as the worker finishes.",
  already_running: "An analysis for this business is already running.",
  fresh: "The stored reviews are still fresh, so nothing was fetched or charged.",
} as const;

/** Queue a review retrieval and assessment for one business (reviews.analyse). */
export function AnalyseReviewsButton({ businessId, hasData }: { businessId: string; hasData: boolean }) {
  const [pending, startTransition] = useTransition();
  const run = (ignoreFreshness: boolean) =>
    startTransition(async () => {
      const result = await requestReviewAnalysis({ businessId, ignoreFreshness });
      if (result.ok) toast.success(OUTCOME_MESSAGES[result.data.outcome] ?? "Done.");
      else toast.error(result.error);
    });
  return (
    <div className="flex flex-wrap gap-2">
      <Button variant="outline" size="sm" disabled={pending} onClick={() => run(false)}>
        <FileSearchIcon /> {pending ? "Queuing…" : hasData ? "Analyse again if stale" : "Analyse reviews"}
      </Button>
      {hasData ? (
        <Button
          variant="ghost"
          size="sm"
          disabled={pending}
          onClick={() => run(true)}
          title="Fetches again even if the stored reviews are fresh. This is a paid provider call outside simulation."
        >
          <RefreshCwIcon /> Re-fetch now
        </Button>
      ) : null}
    </div>
  );
}

const ANY = "any";

/** Queue analyses for many businesses at once, newest first, within the database's per-request cap. */
export function BulkAnalysisDialog({ organisationId }: { organisationId: string }) {
  const [open, setOpen] = useState(false);
  const form = useForm<RequestReviewAnalysisBulkValues>({
    resolver: zodResolver(requestReviewAnalysisBulkSchema),
    defaultValues: { organisationId, state: undefined, industryKey: undefined, minReviews: 1, onlyUnanalysed: true, limit: 50 },
  });
  const errors = form.formState.errors;
  const submit = form.handleSubmit(async (values) => {
    const result = await requestReviewAnalysisBulk(values);
    if (!result.ok) {
      form.setError("limit", { message: result.fieldErrors?.limit?.[0] ?? result.error });
      return;
    }
    const r = result.data;
    toast.success(
      `Queued ${r.queued} of ${r.considered} businesses. ${r.fresh} still fresh, ${r.already_running} already running, ${r.unavailable} with no provider permitted to supply reviews for analysis.`,
    );
    setOpen(false);
    form.reset();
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
        <Button>
          <FileSearchIcon /> Analyse businesses
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Analyse reviews for many businesses</DialogTitle>
            <DialogDescription>
              Reviews are fetched only where the provider&apos;s licence permits analysis and storage, and kept only for
              its retention period. Each business is one background job; fresh data is not fetched again.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="bulk-state">State</FieldLabel>
              <Controller
                control={form.control}
                name="state"
                render={({ field }) => (
                  <Select value={field.value ?? ANY} onValueChange={(v) => field.onChange(v === ANY ? undefined : v)}>
                    <SelectTrigger id="bulk-state" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={ANY}>All states</SelectItem>
                      {AU_STATES.map((s) => (
                        <SelectItem key={s.code} value={s.code}>
                          {s.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="bulk-industry">Industry</FieldLabel>
              <Controller
                control={form.control}
                name="industryKey"
                render={({ field }) => (
                  <Select value={field.value ?? ANY} onValueChange={(v) => field.onChange(v === ANY ? undefined : v)}>
                    <SelectTrigger id="bulk-industry" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={ANY}>All industries</SelectItem>
                      {INDUSTRIES.map((i) => (
                        <SelectItem key={i.key} value={i.key}>
                          {i.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              />
            </Field>
            <Field data-invalid={Boolean(errors.minReviews)}>
              <FieldLabel htmlFor="bulk-min">Listed reviews at least</FieldLabel>
              <Input id="bulk-min" inputMode="numeric" {...form.register("minReviews")} />
              <FieldError errors={[errors.minReviews]} />
            </Field>
            <Field data-invalid={Boolean(errors.limit)}>
              <FieldLabel htmlFor="bulk-limit">Businesses (up to {REVIEW_ANALYSIS_BULK_MAX})</FieldLabel>
              <Input id="bulk-limit" inputMode="numeric" {...form.register("limit")} />
              <FieldError errors={[errors.limit]} />
            </Field>
          </div>
          <Field orientation="horizontal">
            <Controller
              control={form.control}
              name="onlyUnanalysed"
              render={({ field }) => (
                <Checkbox id="bulk-only-new" checked={field.value} onCheckedChange={(v) => field.onChange(v === true)} />
              )}
            />
            <FieldLabel htmlFor="bulk-only-new">Only businesses never analysed</FieldLabel>
          </Field>
          <FieldDescription>
            In simulation the mock provider returns synthetic reviews at no cost. Outside simulation each page is a
            paid provider call within the provider&apos;s budgets.
          </FieldDescription>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={form.formState.isSubmitting}>
              {form.formState.isSubmitting ? "Queuing…" : "Queue analyses"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
