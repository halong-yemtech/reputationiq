"use client";

import {
  ArchiveXIcon,
  BadgeCheckIcon,
  BanIcon,
  CheckIcon,
  ClipboardCheckIcon,
  ExternalLinkIcon,
  GavelIcon,
  PaperclipIcon,
  RefreshCwIcon,
  SaveIcon,
  SendIcon,
  Undo2Icon,
  XIcon,
  type LucideIcon,
} from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { ReasonDialog } from "@/components/common/reason-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { ActionResult } from "@/lib/errors/action-result";
import { CASE_CHANNELS, STAFF_EVIDENCE_KINDS } from "@/lib/validation/schemas";
import {
  addCaseEvidence,
  advanceCase,
  confirmCaseSubmission,
  recordCaseDecision,
  reviewCaseEvidence,
  saveCaseJustification,
  verifyCaseRemoval,
} from "@/server/actions/cases";

const EVIDENCE_LABELS: Record<(typeof STAFF_EVIDENCE_KINDS)[number], string> = {
  policy_reference: "Policy reference",
  screenshot: "Screenshot",
  customer_statement: "Customer statement or records",
  other: "Other",
};

const CHANNEL_LABELS: Record<(typeof CASE_CHANNELS)[number], string> = {
  google_business_profile: "Google Business Profile (manage reviews)",
  google_maps: "Google Maps (flag review)",
  google_support_form: "Google support form",
};

/** Shared state for the small forms below: field errors, a form error, and a pending transition. */
function useActionForm() {
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const run = (action: () => Promise<ActionResult<unknown>>, success: string, after?: () => void) =>
    start(async () => {
      setErrors({});
      setError(null);
      const r = await action();
      if (r.ok) {
        toast.success(success);
        after?.();
      } else {
        setErrors(r.fieldErrors ?? {});
        setError(r.error);
      }
    });
  const formError =
    error && Object.keys(errors).length === 0 ? (
      <p role="alert" className="text-sm text-destructive">
        {error}
      </p>
    ) : null;
  return { errors, pending, run, formError };
}

export function AddEvidenceForm({ caseId }: { caseId: string }) {
  const [kind, setKind] = useState<(typeof STAFF_EVIDENCE_KINDS)[number]>("policy_reference");
  const [description, setDescription] = useState("");
  const [reference, setReference] = useState("");
  const { errors, pending, run, formError } = useActionForm();
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => addCaseEvidence({ caseId, kind, description, reference }), "Evidence added. Someone else must verify it.", () => {
          setDescription("");
          setReference("");
        });
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field data-invalid={Boolean(errors.kind)}>
          <FieldLabel>Kind</FieldLabel>
          <Select value={kind} onValueChange={(v) => setKind(v as typeof kind)}>
            <SelectTrigger aria-label="Kind of evidence">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {STAFF_EVIDENCE_KINDS.map((k) => (
                <SelectItem key={k} value={k}>
                  {EVIDENCE_LABELS[k]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field data-invalid={Boolean(errors.reference)}>
          <FieldLabel htmlFor={`ev-ref-${caseId}`}>Reference (optional)</FieldLabel>
          <Input id={`ev-ref-${caseId}`} maxLength={1000} value={reference} onChange={(e) => setReference(e.target.value)} />
          <FieldDescription>A link, document number or file name.</FieldDescription>
          <FieldError>{errors.reference?.[0]}</FieldError>
        </Field>
      </div>
      <Field data-invalid={Boolean(errors.description)}>
        <FieldLabel htmlFor={`ev-desc-${caseId}`}>What it shows</FieldLabel>
        <Textarea id={`ev-desc-${caseId}`} rows={3} maxLength={4000} value={description} onChange={(e) => setDescription(e.target.value)} />
        <FieldError>{errors.description?.[0]}</FieldError>
      </Field>
      {formError}
      <Button type="submit" disabled={pending}>
        <PaperclipIcon /> {pending ? "Adding…" : "Add evidence"}
      </Button>
    </form>
  );
}

export function EvidenceReviewActions({ evidenceId }: { evidenceId: string }) {
  const review = (decision: "verified" | "rejected") => async (note: string | undefined) => {
    const r = await reviewCaseEvidence({ evidenceId, decision, note });
    if (r.ok) toast.success(decision === "verified" ? "Evidence verified." : "Evidence rejected.");
    return r;
  };
  return (
    <div className="flex flex-wrap gap-2">
      <ReasonDialog
        trigger={
          <Button size="sm">
            <CheckIcon /> Verify
          </Button>
        }
        title="Verify this evidence"
        description="Confirm you checked the evidence yourself and that it supports the case. You cannot verify evidence you added."
        confirmLabel="Verified"
        reasonLabel="Note (optional)"
        required={false}
        onConfirm={review("verified")}
      />
      <ReasonDialog
        trigger={
          <Button size="sm" variant="outline">
            <XIcon /> Reject
          </Button>
        }
        title="Reject this evidence"
        description="Rejected evidence stays on the case for the record but does not support it."
        confirmLabel="Reject"
        required
        minLength={5}
        destructive
        onConfirm={review("rejected")}
      />
    </div>
  );
}

export function JustificationForm({ caseId, initial, policyKey }: { caseId: string; initial: string; policyKey: string | null }) {
  const [text, setText] = useState(initial);
  const { errors, pending, run, formError } = useActionForm();
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(() => saveCaseJustification({ caseId, justification: text }), "Justification saved.");
      }}
    >
      <Field data-invalid={Boolean(errors.justification)}>
        <FieldLabel htmlFor={`just-${caseId}`}>Why the review breaches Google&apos;s policy</FieldLabel>
        <Textarea id={`just-${caseId}`} rows={5} maxLength={4000} value={text} onChange={(e) => setText(e.target.value)} />
        <FieldDescription>
          {policyKey ? `Verified classification: ${policyKey.replaceAll("_", " ")}. ` : ""}
          State facts the evidence supports. Never claim more than the evidence shows; this text is what staff submit to Google.
        </FieldDescription>
        <FieldError>{errors.justification?.[0]}</FieldError>
      </Field>
      {formError}
      <Button type="submit" variant="outline" disabled={pending}>
        <SaveIcon /> {pending ? "Saving…" : "Save justification"}
      </Button>
    </form>
  );
}

type CaseAction = "submit_for_verification" | "approve" | "return_for_evidence" | "not_eligible" | "appeal_eligible" | "close" | "request_check";

const ACTION_ICONS: Record<CaseAction, LucideIcon> = {
  submit_for_verification: ClipboardCheckIcon,
  approve: BadgeCheckIcon,
  return_for_evidence: Undo2Icon,
  not_eligible: BanIcon,
  appeal_eligible: GavelIcon,
  close: ArchiveXIcon,
  request_check: RefreshCwIcon,
};

export function CaseActionButton({
  caseId,
  action,
  label,
  title,
  description,
  success,
  needsReason,
  destructive,
  variant = "default",
}: {
  caseId: string;
  action: CaseAction;
  label: string;
  title: string;
  description: string;
  success: string;
  needsReason: boolean;
  destructive?: boolean;
  variant?: "default" | "outline";
}) {
  const Icon = ACTION_ICONS[action];
  return (
    <ReasonDialog
      trigger={
        <Button variant={destructive ? "destructive" : variant}>
          <Icon />
          {label}
        </Button>
      }
      title={title}
      description={description}
      confirmLabel={label}
      reasonLabel={needsReason ? "Reason" : "Note (optional)"}
      required={needsReason}
      minLength={needsReason ? 5 : 0}
      destructive={destructive}
      onConfirm={async (reason) => {
        const r = await advanceCase({ caseId, action, reason });
        if (r.ok) toast.success(success);
        return r;
      }}
    />
  );
}

/** Staff open Google's official page themselves, submit by hand, then confirm here. One case at a time. */
export function SubmissionForm({ caseId, kind, officialUrl, justification }: { caseId: string; kind: "report" | "appeal"; officialUrl: string | null; justification: string | null }) {
  const [channel, setChannel] = useState<(typeof CASE_CHANNELS)[number]>("google_business_profile");
  const [reference, setReference] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const { errors, pending, run, formError } = useActionForm();
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(
          () => confirmCaseSubmission({ caseId, kind, channel, reference, confirmed }),
          kind === "report" ? "Submission recorded. Monitoring starts in the agreed schedule." : "Appeal recorded.",
        );
      }}
    >
      <ol className="list-decimal space-y-1 pl-5 text-sm text-foreground-light">
        <li>
          Open Google&apos;s official page
          {officialUrl ? (
            <>
              {" "}
              (
              <a href={officialUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-brand-link hover:underline">
                open <ExternalLinkIcon className="size-3" />
              </a>
              )
            </>
          ) : null}{" "}
          signed in with the business&apos;s own access.
        </li>
        <li>{kind === "report" ? "Report the review" : "Request a review of the decision"}, using the approved justification below.</li>
        <li>Come back and confirm what you did. Nothing is submitted automatically, and never in bulk.</li>
      </ol>
      {justification ? <p className="rounded-md bg-surface-200 p-3 text-sm whitespace-pre-wrap">{justification}</p> : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field data-invalid={Boolean(errors.channel)}>
          <FieldLabel>Channel used</FieldLabel>
          <Select value={channel} onValueChange={(v) => setChannel(v as typeof channel)}>
            <SelectTrigger aria-label="Channel used">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {CASE_CHANNELS.map((c) => (
                <SelectItem key={c} value={c}>
                  {CHANNEL_LABELS[c]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field data-invalid={Boolean(errors.reference)}>
          <FieldLabel htmlFor={`sub-ref-${caseId}`}>Google reference (optional)</FieldLabel>
          <Input id={`sub-ref-${caseId}`} maxLength={300} value={reference} onChange={(e) => setReference(e.target.value)} />
          <FieldError>{errors.reference?.[0]}</FieldError>
        </Field>
      </div>
      <Field orientation="horizontal" data-invalid={Boolean(errors.confirmed)}>
        <Checkbox id={`sub-confirm-${caseId}`} checked={confirmed} onCheckedChange={(v) => setConfirmed(v === true)} />
        <FieldLabel htmlFor={`sub-confirm-${caseId}`} className="font-normal">
          I submitted this {kind} myself through Google&apos;s official channel, for this review only.
        </FieldLabel>
      </Field>
      <FieldError>{errors.confirmed?.[0]}</FieldError>
      {formError}
      <Button type="submit" disabled={pending}>
        <SendIcon /> {pending ? "Recording…" : kind === "report" ? "Confirm report submitted" : "Confirm appeal submitted"}
      </Button>
    </form>
  );
}

export function DecisionForm({ caseId }: { caseId: string }) {
  const [decision, setDecision] = useState<"removed" | "rejected">("rejected");
  const [description, setDescription] = useState("");
  const [reference, setReference] = useState("");
  const { errors, pending, run, formError } = useActionForm();
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        run(
          () => recordCaseDecision({ caseId, decision, description, reference }),
          decision === "removed" ? "Removal recorded. The outcome is chargeable and the client is told." : "Decision recorded.",
        );
      }}
    >
      <Field>
        <FieldLabel>Google&apos;s decision</FieldLabel>
        <Select value={decision} onValueChange={(v) => setDecision(v as typeof decision)}>
          <SelectTrigger aria-label="Google's decision">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="rejected">Not removed (report declined)</SelectItem>
            <SelectItem value="removed">Removed</SelectItem>
          </SelectContent>
        </Select>
        <FieldDescription>Record only a decision you have in writing from Google. A review missing from a check is not a decision.</FieldDescription>
      </Field>
      <Field data-invalid={Boolean(errors.description)}>
        <FieldLabel htmlFor={`dec-desc-${caseId}`}>The decision and where it came from</FieldLabel>
        <Textarea id={`dec-desc-${caseId}`} rows={3} maxLength={4000} value={description} onChange={(e) => setDescription(e.target.value)} />
        <FieldError>{errors.description?.[0]}</FieldError>
      </Field>
      <Field data-invalid={Boolean(errors.reference)}>
        <FieldLabel htmlFor={`dec-ref-${caseId}`}>Reference (optional)</FieldLabel>
        <Input id={`dec-ref-${caseId}`} maxLength={1000} value={reference} onChange={(e) => setReference(e.target.value)} />
        <FieldDescription>For example the date and subject of Google&apos;s email to the business.</FieldDescription>
      </Field>
      {formError}
      <Button type="submit" disabled={pending} variant={decision === "removed" ? "default" : "outline"}>
        <GavelIcon /> {pending ? "Recording…" : "Record decision"}
      </Button>
    </form>
  );
}

export function VerifyRemovalButton({ caseId, days }: { caseId: string; days: number }) {
  return (
    <ReasonDialog
      trigger={
        <Button>
          <BadgeCheckIcon /> Verify removal
        </Button>
      }
      title="Verify the removal (agreed method)"
      description={`The review has been missing from complete checks at least ${days} days apart. Look at the listing yourself before confirming: verifying makes the outcome chargeable and tells the client.`}
      confirmLabel="Verify removal"
      reasonLabel="What you checked"
      required
      minLength={10}
      maxLength={1000}
      onConfirm={async (note) => {
        const r = await verifyCaseRemoval({ caseId, note });
        if (r.ok) toast.success("Removal verified. The outcome is chargeable and the client is told.");
        return r;
      }}
    />
  );
}
