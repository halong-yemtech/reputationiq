"use client";

import { ArchiveIcon, BadgeCheckIcon, FilePlusIcon, PencilIcon, SaveIcon } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { ReasonDialog } from "@/components/common/reason-dialog";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { saveTermsVersion, setTermsVersionStatus } from "@/server/actions/commercial";

export function TermsEditor({ termsId, title, body }: { termsId: string | null; title: string; body: string }) {
  const [open, setOpen] = useState(false);
  const [t, setT] = useState(title);
  const [b, setB] = useState(body);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [pending, start] = useTransition();
  if (!open) {
    return (
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        {termsId ? <PencilIcon /> : <FilePlusIcon />} {termsId ? "Edit draft" : "New terms version"}
      </Button>
    );
  }
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          setErrors({});
          const r = await saveTermsVersion({ termsId, title: t, body: b });
          if (r.ok) {
            toast.success("Terms draft saved.");
            setOpen(false);
          } else setErrors(r.fieldErrors ?? { form: [r.error] });
        });
      }}
    >
      <Field data-invalid={Boolean(errors.title)}>
        <FieldLabel htmlFor={`terms-title-${termsId ?? "new"}`}>Title</FieldLabel>
        <Input id={`terms-title-${termsId ?? "new"}`} value={t} onChange={(e) => setT(e.target.value)} />
        <FieldError>{errors.title?.[0]}</FieldError>
      </Field>
      <Field data-invalid={Boolean(errors.body)}>
        <FieldLabel htmlFor={`terms-body-${termsId ?? "new"}`}>Terms</FieldLabel>
        <Textarea id={`terms-body-${termsId ?? "new"}`} rows={14} value={b} onChange={(e) => setB(e.target.value)} />
        <FieldDescription>Plain text. Customers see it in full on the acceptance page. Have it reviewed by a lawyer before approving.</FieldDescription>
        <FieldError>{errors.body?.[0]}</FieldError>
      </Field>
      {errors.form ? <p className="text-sm text-destructive">{errors.form[0]}</p> : null}
      <div className="flex gap-2">
        <Button type="submit" disabled={pending}>
          <SaveIcon /> Save draft
        </Button>
        <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

export function TermsStatusActions({ termsId, status }: { termsId: string; status: string }) {
  return (
    <div className="flex flex-wrap gap-2">
      {status === "draft" ? (
        <ReasonDialog
          trigger={
            <Button size="sm">
              <BadgeCheckIcon /> Approve
            </Button>
          }
          title="Approve these terms"
          description="Only approve terms a lawyer has reviewed. New agreements use the latest approved version; accepted agreements keep theirs."
          confirmLabel="Approve"
          reasonLabel="Legal review reference"
          reasonHint="e.g. the reviewing firm and matter number, or the review date and reviewer."
          required
          onConfirm={async (reference) => {
            const r = await setTermsVersionStatus({ termsId, action: "approve", reference });
            if (r.ok) toast.success("Terms approved.");
            return r.ok ? r : { ...r, fieldErrors: { reason: [r.fieldErrors?.reference?.[0] ?? r.error] } };
          }}
        />
      ) : null}
      {status !== "retired" ? (
        <ReasonDialog
          trigger={
            <Button size="sm" variant="outline">
              <ArchiveIcon /> Retire
            </Button>
          }
          title="Retire these terms"
          description="Retired terms are not used for new agreements. Agreements already sent or accepted keep them."
          confirmLabel="Retire"
          required={false}
          onConfirm={async () => {
            const r = await setTermsVersionStatus({ termsId, action: "retire" });
            if (r.ok) toast.success("Terms retired.");
            return r;
          }}
        />
      ) : null}
    </div>
  );
}
