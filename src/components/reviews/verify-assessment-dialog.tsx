"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { CheckIcon, PencilIcon } from "lucide-react";
import { useState } from "react";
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { CLASSIFICATION_INFO, CLASSIFICATIONS, classificationLabel, type Classification } from "@/lib/intelligence/classification";
import { DECISION_MIN, verifyAssessmentSchema, type VerifyAssessmentValues } from "@/lib/validation/schemas";
import { verifyAssessment } from "@/server/actions/reviews";
import { ReviewText, StarRating } from "./review-text";

export interface VerifiableAssessment {
  id: string;
  classification: string;
  verification_status: string;
  reasons: string[];
  evidence: { rule: string; label: string; start: number; end: number }[];
  rating: number;
  text: string | null;
}

/**
 * Human verification (spec §7): a person confirms the assessor's
 * classification or corrects it. Only confirmed potential violations make a
 * business compliance-eligible; the assessor's own output is kept unchanged.
 */
export function VerifyAssessmentDialog({ assessment }: { assessment: VerifiableAssessment }) {
  const [open, setOpen] = useState(false);
  const alreadyVerified = assessment.verification_status !== "unverified";
  const form = useForm<VerifyAssessmentValues>({
    resolver: zodResolver(verifyAssessmentSchema),
    defaultValues: {
      assessmentId: assessment.id,
      decision: alreadyVerified ? "correct" : "confirm",
      classification: undefined,
      note: "",
    },
  });
  const decision = useWatch({ control: form.control, name: "decision" });
  const errors = form.formState.errors;

  const submit = form.handleSubmit(async (values) => {
    const result = await verifyAssessment(values);
    if (result.ok) {
      toast.success(values.decision === "confirm" ? "Assessment confirmed." : "Assessment corrected.");
      setOpen(false);
      form.reset();
      return;
    }
    const fe = result.fieldErrors ?? {};
    if (fe.classification) form.setError("classification", { message: fe.classification[0] });
    form.setError("note", { message: fe.note?.[0] ?? (fe.classification ? undefined : result.error) });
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
        <Button size="sm" variant="outline">
          {alreadyVerified ? <PencilIcon /> : <CheckIcon />} {alreadyVerified ? "Correct" : "Verify"}
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-xl">
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Verify the assessment</DialogTitle>
            <DialogDescription>
              The assessor classified this review as <strong>{classificationLabel(assessment.classification)}</strong>.
              A low rating or negative sentiment is never grounds for a dispute on its own.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 rounded-md border bg-surface-100 p-3 text-sm">
            <StarRating rating={assessment.rating} />
            <p>
              <ReviewText text={assessment.text} evidence={assessment.evidence} />
            </p>
            {assessment.reasons.length > 0 ? (
              <ul className="list-disc pl-5 text-xs text-foreground-light">
                {assessment.reasons.map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
            ) : null}
          </div>
          {!alreadyVerified ? (
            <Field>
              <FieldLabel htmlFor="verify-decision">Decision</FieldLabel>
              <Controller
                control={form.control}
                name="decision"
                render={({ field }) => (
                  <Select value={field.value} onValueChange={field.onChange}>
                    <SelectTrigger id="verify-decision" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="confirm">Confirm the assessor&apos;s classification</SelectItem>
                      <SelectItem value="correct">Correct it</SelectItem>
                    </SelectContent>
                  </Select>
                )}
              />
            </Field>
          ) : null}
          {decision === "correct" ? (
            <Field data-invalid={Boolean(errors.classification)}>
              <FieldLabel htmlFor="verify-classification">Correct classification</FieldLabel>
              <Controller
                control={form.control}
                name="classification"
                render={({ field }) => (
                  <Select value={field.value ?? ""} onValueChange={(v) => field.onChange(v as Classification)}>
                    <SelectTrigger id="verify-classification" className="w-full" aria-invalid={Boolean(errors.classification)}>
                      <SelectValue placeholder="Choose a classification" />
                    </SelectTrigger>
                    <SelectContent>
                      {CLASSIFICATIONS.map((c) => (
                        <SelectItem key={c} value={c}>
                          {CLASSIFICATION_INFO[c].label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              />
              <FieldError errors={[errors.classification]} />
            </Field>
          ) : null}
          <Field data-invalid={Boolean(errors.note)}>
            <FieldLabel htmlFor="verify-note">Note{decision === "correct" ? "" : " (optional)"}</FieldLabel>
            <Textarea id="verify-note" rows={3} aria-invalid={Boolean(errors.note)} {...form.register("note")} />
            {decision === "correct" ? (
              <FieldDescription>Explain the correction in at least {DECISION_MIN} characters.</FieldDescription>
            ) : null}
            <FieldError errors={[errors.note]} />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={form.formState.isSubmitting}>
              {form.formState.isSubmitting ? "Saving…" : decision === "confirm" ? "Confirm" : "Save correction"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
