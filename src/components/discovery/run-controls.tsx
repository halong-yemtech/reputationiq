"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { PauseIcon, PlayIcon, SquareIcon } from "lucide-react";
import { useState } from "react";
import { useForm } from "react-hook-form";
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
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import type { RunRow } from "@/lib/data/queries";
import { audToMicros, formatAudMicros } from "@/lib/money";
import { REASON_MAX } from "@/lib/validation/schemas";
import { controlDiscoveryRun } from "@/server/actions/discovery";

const resumeSchema = z.object({
  additionalBudgetAud: z
    .string()
    .trim()
    .refine((v) => v === "" || audToMicros(v) !== null, "Enter an amount in dollars, such as 2.50."),
  reason: z.string().trim().max(REASON_MAX),
});

function ResumeDialog({ run }: { run: RunRow }) {
  const [open, setOpen] = useState(false);
  const budgetPause = run.pause_reason === "budget_exhausted";
  const form = useForm<z.infer<typeof resumeSchema>>({
    resolver: zodResolver(resumeSchema),
    defaultValues: { additionalBudgetAud: "", reason: "" },
  });
  const errors = form.formState.errors;
  const submit = form.handleSubmit(async (values) => {
    const result = await controlDiscoveryRun({
      runId: run.id,
      action: "resume",
      reason: values.reason || undefined,
      additionalBudgetAud: values.additionalBudgetAud || undefined,
    });
    if (result.ok) {
      toast.success(`Run #${run.run_number} resumed.`);
      setOpen(false);
      form.reset();
    } else {
      const field = result.fieldErrors?.additionalBudgetAud ? "additionalBudgetAud" : "reason";
      form.setError(field, { message: result.fieldErrors?.[field]?.[0] ?? result.error });
    }
  });
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline">
          <PlayIcon /> Resume
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Resume run #{run.run_number}</DialogTitle>
            <DialogDescription>
              The run continues from its saved page checkpoints. Spent so far: {formatAudMicros(run.cost_micros)} of{" "}
              {formatAudMicros(run.budget_micros)}.
              {budgetPause ? " It paused because its budget ran out; budgets are never raised automatically." : ""}
            </DialogDescription>
          </DialogHeader>
          <Field data-invalid={Boolean(errors.additionalBudgetAud)}>
            <FieldLabel htmlFor="resume-budget">Additional budget (AUD){budgetPause ? "" : " (optional)"}</FieldLabel>
            <Input id="resume-budget" inputMode="decimal" placeholder="0.00" {...form.register("additionalBudgetAud")} />
            <FieldDescription>Added to this run only. The campaign&apos;s budget per run is unchanged.</FieldDescription>
            <FieldError errors={[errors.additionalBudgetAud]} />
          </Field>
          <Field data-invalid={Boolean(errors.reason)}>
            <FieldLabel htmlFor="resume-reason">Note (optional)</FieldLabel>
            <Textarea id="resume-reason" rows={2} {...form.register("reason")} />
            <FieldError errors={[errors.reason]} />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={form.formState.isSubmitting}>
              {form.formState.isSubmitting ? "Working…" : "Resume run"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Pause, resume and cancel for one run (discovery.manage). The database enforces the allowed transitions. */
export function RunControls({ run }: { run: RunRow }) {
  const act = (action: "pause" | "cancel") => async (reason: string | undefined) => {
    const result = await controlDiscoveryRun({ runId: run.id, action, reason });
    if (result.ok) toast.success(`Run #${run.run_number} ${action === "pause" ? "paused" : "cancelled"}.`);
    return result;
  };
  const canPause = run.status === "queued" || run.status === "running";
  const canResume = run.status === "paused" || run.status === "failed";
  const canCancel = run.status !== "completed" && run.status !== "cancelled";
  if (!canPause && !canResume && !canCancel) return null;
  return (
    <div className="flex flex-wrap justify-end gap-2">
      {canPause ? (
        <ReasonDialog
          trigger={
            <Button size="sm" variant="outline">
              <PauseIcon /> Pause
            </Button>
          }
          title={`Pause run #${run.run_number}`}
          description="Pages already queued finish; no new pages are requested until the run is resumed."
          confirmLabel="Pause run"
          required={false}
          onConfirm={act("pause")}
        />
      ) : null}
      {canResume ? <ResumeDialog run={run} /> : null}
      {canCancel ? (
        <ReasonDialog
          trigger={
            <Button size="sm" variant="destructive">
              <SquareIcon /> Cancel
            </Button>
          }
          title={`Cancel run #${run.run_number}`}
          description="A cancelled run cannot be resumed. Businesses already recorded are kept."
          confirmLabel="Cancel run"
          required
          destructive
          onConfirm={act("cancel")}
        />
      ) : null}
    </div>
  );
}
