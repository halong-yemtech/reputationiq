"use client";

import { CheckIcon, CopyIcon, FlagIcon, PhoneIcon, RotateCcwIcon, StickyNoteIcon, ThumbsDownIcon, ThumbsUpIcon, XIcon } from "lucide-react";
import { useState, useTransition, type ReactNode } from "react";
import { toast } from "sonner";
import { ReasonDialog } from "@/components/common/reason-dialog";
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
import { Textarea } from "@/components/ui/textarea";
import type { ActionResult } from "@/lib/errors/action-result";
import { CLASSIFICATION_INFO, CLASSIFICATIONS, isViolationClass } from "@/lib/intelligence/classification";
import {
  GOOGLE_REPORT_CHANNEL_LABELS,
  GOOGLE_REPORT_CHANNELS,
  LEAD_CALL_OUTCOME_LABELS,
  LEAD_CALL_OUTCOMES,
} from "@/lib/validation/schemas";
import { createOrderInvoice } from "@/server/actions/finance";
import {
  addBusinessNote,
  cancelReviewOrder,
  createOrderAuthorisation,
  decideOrderItem,
  logLeadCall,
  recordGoogleReport,
  recordReviewOutcome,
  setGoogleReference,
} from "@/server/actions/orders";

/*
 * Staff actions of the order flow. Every rule is enforced by the database;
 * these forms only collect the input and show its answer.
 */

/** Google policies a review can be approved under: only classes that can breach a policy. */
export const POLICY_CHOICES = CLASSIFICATIONS.filter(isViolationClass).map((key) => ({ key, label: CLASSIFICATION_INFO[key].label }));

function errorOf(result: ActionResult<unknown>, field: string): string | undefined {
  return result.ok ? undefined : (result.fieldErrors?.[field]?.[0] ?? result.error);
}

/** A dialog with a form whose submit runs a Server Action and closes on success. */
function ActionDialog({
  trigger,
  title,
  description,
  confirmLabel,
  children,
  onSubmit,
  onOpenChange,
  destructive,
}: {
  trigger: ReactNode;
  title: string;
  description: ReactNode;
  confirmLabel: string;
  children: ReactNode;
  onSubmit: () => Promise<boolean>;
  onOpenChange?: (open: boolean) => void;
  destructive?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const change = (next: boolean) => {
    setOpen(next);
    onOpenChange?.(next);
  };
  return (
    <Dialog open={open} onOpenChange={change}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            start(async () => {
              if (await onSubmit()) change(false);
            });
          }}
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          {children}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => change(false)}>
              Cancel
            </Button>
            <Button type="submit" variant={destructive ? "destructive" : "default"} disabled={pending} loading={pending}>
              {pending ? "Working…" : confirmLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/* -------------------------------------------------------------------------- */
/* Approving ordered reviews                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Approve one ordered review under a Google policy (a low rating alone is never
 * grounds), decline it with a reason, or put it back to "to check".
 */
export function ReviewDecision({
  itemId,
  status,
  suggestedPolicy,
}: {
  itemId: string;
  status: "pending" | "approved" | "declined";
  suggestedPolicy: string | null;
}) {
  const [policy, setPolicy] = useState<string>(
    suggestedPolicy && POLICY_CHOICES.some((p) => p.key === suggestedPolicy) ? suggestedPolicy : "",
  );
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();

  if (status !== "pending") {
    return (
      <Button
        variant="ghost"
        size="sm"
        disabled={pending} loading={pending}
        onClick={() =>
          start(async () => {
            const r = await decideOrderItem({ itemId, decision: "pending" });
            if (!r.ok) toast.error(r.error);
          })
        }
      >
        <RotateCcwIcon /> Undo
      </Button>
    );
  }

  return (
    <div className="flex flex-wrap items-center gap-2">
      <ActionDialog
        trigger={
          <Button size="sm">
            <ThumbsUpIcon /> Approve
          </Button>
        }
        title="Approve this review"
        description="Approve only a review that appears to breach a Google policy. A low rating or an unwelcome opinion is never grounds."
        confirmLabel="Approve"
        onOpenChange={() => setError(undefined)}
        onSubmit={async () => {
          const r = await decideOrderItem({ itemId, decision: "approve", policyKey: policy });
          if (!r.ok) setError(errorOf(r, "policyKey"));
          return r.ok;
        }}
      >
        <Field data-invalid={Boolean(error)}>
          <FieldLabel htmlFor={`policy-${itemId}`}>Google policy it breaches</FieldLabel>
          <Select value={policy} onValueChange={setPolicy}>
            <SelectTrigger id={`policy-${itemId}`} className="w-full">
              <SelectValue placeholder="Choose a policy" />
            </SelectTrigger>
            <SelectContent>
              {POLICY_CHOICES.map((p) => (
                <SelectItem key={p.key} value={p.key}>
                  {p.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <FieldError errors={error ? [{ message: error }] : []} />
        </Field>
      </ActionDialog>
      <ReasonDialog
        trigger={
          <Button size="sm" variant="outline">
            <ThumbsDownIcon /> Decline
          </Button>
        }
        title="Decline this review"
        description="The customer is not charged for it. Say why, for the record."
        confirmLabel="Decline"
        reasonLabel="Why it cannot be reported"
        required
        minLength={3}
        maxLength={500}
        destructive
        onConfirm={(reason) => decideOrderItem({ itemId, decision: "decline", reason })}
      />
    </div>
  );
}

export function CancelOrderButton({ orderId }: { orderId: string }) {
  return (
    <ReasonDialog
      trigger={
        <Button size="sm" variant="outline">
          <XIcon /> Cancel order
        </Button>
      }
      title="Cancel this order"
      description="Only an order with nothing reported to Google can be cancelled. The customer is not charged."
      confirmLabel="Cancel order"
      required
      destructive
      onConfirm={(reason) => cancelReviewOrder({ orderId, reason: reason ?? "" })}
    />
  );
}

/* -------------------------------------------------------------------------- */
/* Reporting to Google by hand                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Records that approved reviews were reported to Google by a person, through
 * Google's own forms. Reports can go in parts; each part gets Google's
 * reference when it arrives.
 */
export function GoogleReportDialog({
  orderId,
  items,
}: {
  orderId: string;
  items: readonly { id: string; label: string }[];
}) {
  const [selected, setSelected] = useState<string[]>(items.map((i) => i.id));
  const [channel, setChannel] = useState<string>("business_profile");
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});

  if (items.length === 0) return null;
  return (
    <ActionDialog
      trigger={
        <Button size="sm">
          <FlagIcon /> Report to Google
        </Button>
      }
      title="Record a report to Google"
      description="Report the reviews yourself in Google's form first, then record here which reviews went in this part and Google's reference."
      confirmLabel="Record report"
      onOpenChange={(open) => {
        if (open) setSelected(items.map((i) => i.id));
        setErrors({});
      }}
      onSubmit={async () => {
        const r = await recordGoogleReport({ orderId, itemIds: selected, channel, reference, note });
        if (r.ok) {
          toast.success(`Part ${r.data.part} recorded.`);
          return true;
        }
        setErrors({ itemIds: errorOf(r, "itemIds"), channel: errorOf(r, "channel"), reference: r.fieldErrors?.reference?.[0] });
        if (!r.fieldErrors) toast.error(r.error);
        return false;
      }}
    >
      <Field data-invalid={Boolean(errors.itemIds)}>
        <FieldLabel>Reviews in this part</FieldLabel>
        <div className="max-h-56 space-y-2 overflow-y-auto rounded-md border p-3">
          {items.map((i) => (
            <label key={i.id} className="flex items-start gap-2 text-sm">
              <Checkbox
                checked={selected.includes(i.id)}
                onCheckedChange={(v) => setSelected((s) => (v ? [...s, i.id] : s.filter((x) => x !== i.id)))}
              />
              <span>{i.label}</span>
            </label>
          ))}
        </div>
        <FieldError errors={errors.itemIds ? [{ message: errors.itemIds }] : []} />
      </Field>
      <Field data-invalid={Boolean(errors.channel)}>
        <FieldLabel htmlFor="report-channel">Reported through</FieldLabel>
        <Select value={channel} onValueChange={setChannel}>
          <SelectTrigger id="report-channel" className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {GOOGLE_REPORT_CHANNELS.map((c) => (
              <SelectItem key={c} value={c}>
                {GOOGLE_REPORT_CHANNEL_LABELS[c]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      <Field data-invalid={Boolean(errors.reference)}>
        <FieldLabel htmlFor="report-reference">Google reference (optional)</FieldLabel>
        <Input id="report-reference" value={reference} onChange={(e) => setReference(e.target.value)} maxLength={200} />
        <FieldDescription>Add it later if Google sends it by email.</FieldDescription>
        <FieldError errors={errors.reference ? [{ message: errors.reference }] : []} />
      </Field>
      <Field>
        <FieldLabel htmlFor="report-note">Note (optional)</FieldLabel>
        <Textarea id="report-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} />
      </Field>
    </ActionDialog>
  );
}

export function GoogleReferenceButton({ reportId, current }: { reportId: string; current: string | null }) {
  const [reference, setReference] = useState(current ?? "");
  const [error, setError] = useState<string>();
  return (
    <ActionDialog
      trigger={
        <Button size="sm" variant="ghost">
          {current ? "Change reference" : "Add Google reference"}
        </Button>
      }
      title="Google's reference"
      description="The case or ticket number from Google's confirmation email."
      confirmLabel="Save"
      onOpenChange={() => setError(undefined)}
      onSubmit={async () => {
        const r = await setGoogleReference({ reportId, reference });
        if (!r.ok) setError(errorOf(r, "reference"));
        return r.ok;
      }}
    >
      <Field data-invalid={Boolean(error)}>
        <FieldLabel htmlFor={`ref-${reportId}`}>Reference</FieldLabel>
        <Input id={`ref-${reportId}`} value={reference} onChange={(e) => setReference(e.target.value)} maxLength={200} />
        <FieldError errors={error ? [{ message: error }] : []} />
      </Field>
    </ActionDialog>
  );
}

/* -------------------------------------------------------------------------- */
/* Google's decision                                                           */
/* -------------------------------------------------------------------------- */

const BASIS_CHOICES = {
  removed: [
    { value: "google_decision", label: "Google's email says it was removed" },
    { value: "customer_confirmed", label: "The customer confirmed it is gone" },
  ],
  stays_online: [
    { value: "google_decision", label: "Google's email says it stays" },
    { value: "still_visible", label: "Still visible after Google's review" },
  ],
} as const;

/**
 * Records Google's decision on one reported review. A review missing from the
 * listing is never taken as removed: a removal needs Google's decision or the
 * customer's confirmation, and a note of what was seen.
 */
export function ReviewOutcomeDialog({ itemId, label }: { itemId: string; label: string }) {
  const [outcome, setOutcome] = useState<"removed" | "stays_online">("removed");
  const [basis, setBasis] = useState<string>("google_decision");
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});
  return (
    <ActionDialog
      trigger={
        <Button size="sm" variant="outline">
          <CheckIcon /> Google decided
        </Button>
      }
      title="Google's decision"
      description={label}
      confirmLabel="Record decision"
      onOpenChange={() => setErrors({})}
      onSubmit={async () => {
        const r = await recordReviewOutcome({ itemId, outcome, basis, note });
        if (!r.ok) setErrors({ basis: r.fieldErrors?.basis?.[0], note: errorOf(r, "note") });
        return r.ok;
      }}
    >
      <Field>
        <FieldLabel htmlFor={`outcome-${itemId}`}>Decision</FieldLabel>
        <Select
          value={outcome}
          onValueChange={(v) => {
            setOutcome(v as "removed" | "stays_online");
            setBasis("google_decision");
          }}
        >
          <SelectTrigger id={`outcome-${itemId}`} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="removed">Removed (charged)</SelectItem>
            <SelectItem value="stays_online">Stays online (free)</SelectItem>
          </SelectContent>
        </Select>
      </Field>
      <Field data-invalid={Boolean(errors.basis)}>
        <FieldLabel htmlFor={`basis-${itemId}`}>How you know</FieldLabel>
        <Select value={basis} onValueChange={setBasis}>
          <SelectTrigger id={`basis-${itemId}`} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {BASIS_CHOICES[outcome].map((b) => (
              <SelectItem key={b.value} value={b.value}>
                {b.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <FieldError errors={errors.basis ? [{ message: errors.basis }] : []} />
      </Field>
      <Field data-invalid={Boolean(errors.note)}>
        <FieldLabel htmlFor={`note-${itemId}`}>What you saw</FieldLabel>
        <Textarea id={`note-${itemId}`} rows={3} value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} />
        <FieldDescription>For example the date and wording of Google&apos;s email.</FieldDescription>
        <FieldError errors={errors.note ? [{ message: errors.note }] : []} />
      </Field>
    </ActionDialog>
  );
}

export function InvoiceOrderButton({ orderId, count }: { orderId: string; count: number }) {
  const [pending, start] = useTransition();
  if (count === 0) return null;
  return (
    <Button
      size="sm"
      disabled={pending} loading={pending}
      onClick={() =>
        start(async () => {
          const r = await createOrderInvoice({ orderId });
          if (r.ok) toast.success(r.data.issued ? "Invoice created and issued." : "Draft invoice created.");
          else toast.error(r.error);
        })
      }
    >
      {pending ? "Creating…" : `Invoice ${count} removed review${count === 1 ? "" : "s"}`}
    </Button>
  );
}

/** Makes an order's missing letter of authorisation (the worker normally does, right after the order). */
export function CreateAuthorisationButton({ orderId }: { orderId: string }) {
  const [pending, start] = useTransition();
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={pending}
      loading={pending}
      onClick={() =>
        start(async () => {
          const r = await createOrderAuthorisation({ orderId });
          if (r.ok) toast.success(r.message ?? "Letter of authorisation made.");
          else toast.error(r.error);
        })
      }
    >
      {pending ? "Making…" : "Make it now"}
    </Button>
  );
}

/* -------------------------------------------------------------------------- */
/* Calls, notes and links                                                      */
/* -------------------------------------------------------------------------- */

export function LogCallDialog({ businessId, label = "Log call", size = "sm" }: { businessId: string; label?: string; size?: "sm" | "default" }) {
  const [outcome, setOutcome] = useState<string>("reached");
  const [note, setNote] = useState("");
  const [callbackAt, setCallbackAt] = useState("");
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});
  return (
    <ActionDialog
      trigger={
        <Button size={size} variant="outline">
          <PhoneIcon /> {label}
        </Button>
      }
      title="Log a call"
      description="What happened on the call. Calls are kept in the customer file's history."
      confirmLabel="Save call"
      onOpenChange={() => setErrors({})}
      onSubmit={async () => {
        const r = await logLeadCall({ businessId, outcome, note, callbackAt: outcome === "callback" ? callbackAt : undefined });
        if (!r.ok) setErrors({ outcome: r.fieldErrors?.outcome?.[0], note: r.fieldErrors?.note?.[0], callbackAt: errorOf(r, "callbackAt") });
        return r.ok;
      }}
    >
      <Field>
        <FieldLabel htmlFor={`call-outcome-${businessId}`}>Outcome</FieldLabel>
        <Select value={outcome} onValueChange={setOutcome}>
          <SelectTrigger id={`call-outcome-${businessId}`} className="w-full">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {LEAD_CALL_OUTCOMES.map((o) => (
              <SelectItem key={o} value={o}>
                {LEAD_CALL_OUTCOME_LABELS[o]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      {outcome === "callback" ? (
        <Field data-invalid={Boolean(errors.callbackAt)}>
          <FieldLabel htmlFor={`call-back-${businessId}`}>Call back at</FieldLabel>
          <Input id={`call-back-${businessId}`} type="datetime-local" value={callbackAt} onChange={(e) => setCallbackAt(e.target.value)} />
          <FieldError errors={errors.callbackAt ? [{ message: errors.callbackAt }] : []} />
        </Field>
      ) : null}
      <Field data-invalid={Boolean(errors.note)}>
        <FieldLabel htmlFor={`call-note-${businessId}`}>Note (optional)</FieldLabel>
        <Textarea id={`call-note-${businessId}`} rows={3} value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} />
        <FieldError errors={errors.note ? [{ message: errors.note }] : []} />
      </Field>
    </ActionDialog>
  );
}

export function AddNoteForm({ businessId }: { businessId: string }) {
  const [body, setBody] = useState("");
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await addBusinessNote({ businessId, body });
          if (r.ok) {
            setBody("");
            setError(undefined);
          } else setError(errorOf(r, "body"));
        });
      }}
    >
      <Field data-invalid={Boolean(error)}>
        <FieldLabel htmlFor={`note-${businessId}`} className="sr-only">
          Note
        </FieldLabel>
        <Textarea id={`note-${businessId}`} rows={2} placeholder="Add a note" value={body} onChange={(e) => setBody(e.target.value)} maxLength={2000} />
        <FieldError errors={error ? [{ message: error }] : []} />
      </Field>
      <Button type="submit" size="sm" variant="outline" disabled={pending || body.trim() === ""} loading={pending}>
        <StickyNoteIcon /> {pending ? "Saving…" : "Add note"}
      </Button>
    </form>
  );
}

export function CopyButton({ value, label, size = "sm" }: { value: string; label: string; size?: "sm" | "default" }) {
  return (
    <Button
      size={size}
      variant="outline"
      type="button"
      onClick={() =>
        navigator.clipboard.writeText(value).then(
          () => toast.success("Copied."),
          () => toast.error("Could not copy. Select the link and copy it by hand."),
        )
      }
    >
      <CopyIcon /> {label}
    </Button>
  );
}
