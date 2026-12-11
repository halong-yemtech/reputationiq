"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { BadgeCheckIcon, CalculatorIcon, RotateCcwIcon, XCircleIcon } from "lucide-react";
import { useState, useTransition } from "react";
import { Controller, useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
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
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { DECISION_MAX, DECISION_MIN, DISQUALIFICATION_CODES } from "@/lib/validation/schemas";
import {
  disqualifyOpportunity,
  qualifyOpportunity,
  reopenOpportunity,
  requestOpportunityRescore,
} from "@/server/actions/opportunities";

export const DISQUALIFICATION_LABELS: Record<(typeof DISQUALIFICATION_CODES)[number], string> = {
  not_a_fit: "Not a fit for the service",
  no_legitimate_cases: "No legitimate cases",
  compliance: "Compliance concern",
  duplicate: "Duplicate record",
  business_closed: "Business closed",
  other: "Other",
};

const disqualifyFormSchema = z.object({
  code: z.enum(DISQUALIFICATION_CODES, "Choose a reason."),
  reason: z
    .string()
    .trim()
    .min(DECISION_MIN, `At least ${DECISION_MIN} characters.`)
    .max(DECISION_MAX, `At most ${DECISION_MAX} characters.`),
});

function DisqualifyDialog({ opportunityId }: { opportunityId: string }) {
  const [open, setOpen] = useState(false);
  const form = useForm<z.input<typeof disqualifyFormSchema>>({
    resolver: zodResolver(disqualifyFormSchema),
    defaultValues: { code: undefined, reason: "" },
  });
  const errors = form.formState.errors;
  const submit = form.handleSubmit(async (values) => {
    const result = await disqualifyOpportunity({ opportunityId, ...values });
    if (result.ok) {
      toast.success("Opportunity disqualified.");
      setOpen(false);
      form.reset();
    } else {
      form.setError("reason", { message: result.fieldErrors?.reason?.[0] ?? result.error });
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
          <XCircleIcon /> Disqualify
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Disqualify this opportunity</DialogTitle>
            <DialogDescription>
              It leaves the open list and counts as a &ldquo;not suitable&rdquo; outcome in the statistics. It can be
              reopened later.
            </DialogDescription>
          </DialogHeader>
          <Field data-invalid={Boolean(errors.code)}>
            <FieldLabel htmlFor="dq-code">Reason</FieldLabel>
            <Controller
              control={form.control}
              name="code"
              render={({ field }) => (
                <Select value={field.value ?? ""} onValueChange={field.onChange}>
                  <SelectTrigger id="dq-code" className="w-full" aria-invalid={Boolean(errors.code)}>
                    <SelectValue placeholder="Choose a reason" />
                  </SelectTrigger>
                  <SelectContent>
                    {DISQUALIFICATION_CODES.map((c) => (
                      <SelectItem key={c} value={c}>
                        {DISQUALIFICATION_LABELS[c]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            />
            <FieldError errors={[errors.code]} />
          </Field>
          <Field data-invalid={Boolean(errors.reason)}>
            <FieldLabel htmlFor="dq-reason">Explanation</FieldLabel>
            <Textarea id="dq-reason" rows={3} aria-invalid={Boolean(errors.reason)} {...form.register("reason")} />
            <FieldError errors={[errors.reason]} />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="destructive" disabled={form.formState.isSubmitting}>
              {form.formState.isSubmitting ? "Working…" : "Disqualify"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function RescoreButton({ opportunityId }: { opportunityId: string }) {
  const [pending, startTransition] = useTransition();
  return (
    <Button
      variant="ghost"
      disabled={pending}
      onClick={() =>
        startTransition(async () => {
          const result = await requestOpportunityRescore({ opportunityId });
          if (result.ok) toast.success("Rescore queued with the active model and the latest estimates.");
          else toast.error(result.error);
        })
      }
    >
      <CalculatorIcon /> {pending ? "Queuing…" : "Rescore"}
    </Button>
  );
}

/**
 * Status actions. Qualification is offered only when the database already
 * reports the opportunity as compliance-eligible, and the database checks
 * again: a score or expected value can never override compliance.
 */
export function OpportunityActions({
  opportunityId,
  status,
  complianceStatus,
  businessActive,
}: {
  opportunityId: string;
  status: "identified" | "assessed" | "qualified" | "disqualified";
  complianceStatus: "eligible" | "needs_review" | "ineligible";
  businessActive: boolean;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      {status === "assessed" ? (
        complianceStatus === "eligible" ? (
          <ReasonDialog
            trigger={
              <Button>
                <BadgeCheckIcon /> Qualify as lead
              </Button>
            }
            title="Qualify this opportunity as a lead"
            description="A person has confirmed at least one review as a potential policy violation. Qualifying makes it a lead with you as owner; no outreach happens until campaigns are approved."
            confirmLabel="Qualify"
            reasonLabel="Note"
            required={false}
            maxLength={DECISION_MAX}
            onConfirm={async (note) => {
              const result = await qualifyOpportunity({ opportunityId, note });
              if (result.ok) toast.success("Qualified as a lead.");
              return result;
            }}
          />
        ) : (
          <Button disabled title="A person must confirm at least one potential violation first.">
            <BadgeCheckIcon /> Qualify as lead
          </Button>
        )
      ) : null}
      {status !== "disqualified" ? <DisqualifyDialog opportunityId={opportunityId} /> : null}
      {status === "disqualified" && businessActive ? (
        <ReasonDialog
          trigger={
            <Button variant="outline">
              <RotateCcwIcon /> Reopen
            </Button>
          }
          title="Reopen this opportunity"
          description="It returns to assessed, and its compliance is checked again."
          confirmLabel="Reopen"
          required
          minLength={DECISION_MIN}
          maxLength={DECISION_MAX}
          onConfirm={async (reason) => {
            const result = await reopenOpportunity({ opportunityId, reason });
            if (result.ok) toast.success("Opportunity reopened.");
            return result;
          }}
        />
      ) : null}
      {status !== "disqualified" ? <RescoreButton opportunityId={opportunityId} /> : null}
    </div>
  );
}
