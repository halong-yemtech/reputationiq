"use client";

import {
  BookmarkPlusIcon,
  CheckIcon,
  EyeIcon,
  HashIcon,
  Link2Icon,
  MoreHorizontalIcon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useState, useTransition, type ReactNode } from "react";
import { toast } from "sonner";
import { DateTime } from "@/components/common/date-time";
import { GoogleKindBadge, reportedReviewLabel } from "@/components/orders/google-email-status";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import type { GoogleEmailBody, GoogleEmailRow, GoogleOpenReport, GoogleReportedItem } from "@/lib/data/google-emails";
import type { ActionResult } from "@/lib/errors/action-result";
import { suggestedOutcome } from "@/lib/google/report-email";
import { GOOGLE_REPORT_CHANNEL_LABELS } from "@/lib/validation/schemas";
import {
  assignGoogleReportEmail,
  confirmGoogleReportEmail,
  dismissGoogleReportEmail,
  getGoogleEmailBody,
  saveGoogleReferenceFromEmail,
} from "@/server/actions/google-emails";

/*
 * Staff actions on one of Google's emails. The CRM only suggests what Google
 * decided; a person confirms it (recorded through the review outcome, so it
 * can drive an invoice), matches the email to a report, saves its reference,
 * or sets it aside. Every rule is enforced by the database.
 */

export interface GoogleEmailPermissions {
  /** cases.verify: record Google's decision. */
  verify: boolean;
  /** orders.manage: assign and dismiss. */
  manage: boolean;
  /** cases.manage: save Google's reference on a report. */
  report: boolean;
}

type DialogKind = "confirm" | "assign" | "dismiss" | "reference" | "view" | null;

const channelLabel = (c: string) => GOOGLE_REPORT_CHANNEL_LABELS[c as keyof typeof GOOGLE_REPORT_CHANNEL_LABELS] ?? c;
const errorOf = (r: ActionResult<unknown>, field: string) => (r.ok ? undefined : (r.fieldErrors?.[field]?.[0] ?? undefined));

export function GoogleEmailActions({
  email,
  items,
  reports = [],
  can,
}: {
  email: GoogleEmailRow;
  /** Reported reviews of the matched order, still waiting for Google's decision. */
  items: readonly GoogleReportedItem[];
  /** Reports of open orders, to assign the email to. */
  reports?: readonly GoogleOpenReport[];
  can: GoogleEmailPermissions;
}) {
  const [dialog, setDialog] = useState<DialogKind>(null);
  const [saving, startSaving] = useTransition();
  const open = email.status === "pending" || email.status === "info";
  const matched = email.order !== null;
  const canSaveReference = can.report && email.report !== null && !email.report.google_reference && email.references.length > 0;
  const close = () => setDialog(null);

  const saveOnlyReference = () =>
    startSaving(async () => {
      const r = await saveGoogleReferenceFromEmail({ emailId: email.id, reference: email.references[0] });
      if (r.ok) toast.success(`Reference ${email.references[0]} saved on part ${email.report?.part}.`);
      else toast.error(r.error);
    });

  return (
    <div className="flex items-center justify-end gap-1.5">
      {open && matched && can.verify ? (
        <Button size="sm" variant={email.status === "pending" ? "default" : "outline"} onClick={() => setDialog("confirm")}>
          <CheckIcon /> Confirm
        </Button>
      ) : null}
      {open && !matched && can.manage ? (
        <Button size="sm" variant="outline" onClick={() => setDialog("assign")}>
          <Link2Icon /> Assign
        </Button>
      ) : null}
      {canSaveReference ? (
        <Button
          size="sm"
          variant="ghost"
          loading={saving}
          title="Store Google's reference on the report, so later emails match by it"
          onClick={() => (email.references.length === 1 ? saveOnlyReference() : setDialog("reference"))}
        >
          <BookmarkPlusIcon /> Save reference
        </Button>
      ) : null}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="icon-sm" variant="ghost" aria-label="More actions for this email">
            <MoreHorizontalIcon />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48">
          <DropdownMenuItem onSelect={() => setDialog("view")}>
            <EyeIcon /> View email
          </DropdownMenuItem>
          {open && can.manage ? (
            <DropdownMenuItem onSelect={() => setDialog("assign")}>
              <Link2Icon /> {matched ? "Assign to another report" : "Assign to a report"}
            </DropdownMenuItem>
          ) : null}
          {open && can.manage ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={() => setDialog("dismiss")}>
                <XIcon /> Dismiss
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>

      {dialog === "confirm" ? <ConfirmDialog email={email} items={items} onClose={close} /> : null}
      {dialog === "assign" ? <AssignDialog email={email} reports={reports} onClose={close} /> : null}
      {dialog === "dismiss" ? <DismissDialog email={email} onClose={close} /> : null}
      {dialog === "reference" ? <ReferenceDialog email={email} onClose={close} /> : null}
      {dialog === "view" ? <ViewDialog email={email} onClose={close} /> : null}
    </div>
  );
}

/** A dialog that is open while mounted; closing unmounts it, so each opening starts fresh. */
function ActionDialog({
  title,
  description,
  children,
  footer,
  onClose,
  onSubmit,
  wide = false,
}: {
  title: string;
  description: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
  onSubmit?: () => void;
  wide?: boolean;
}) {
  return (
    <Dialog open onOpenChange={(next) => (next ? undefined : onClose())}>
      <DialogContent className={wide ? "sm:max-w-2xl" : undefined}>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            onSubmit?.();
          }}
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{description}</DialogDescription>
          </DialogHeader>
          {children}
          {footer ? <DialogFooter>{footer}</DialogFooter> : null}
        </form>
      </DialogContent>
    </Dialog>
  );
}

function EmailLine({ email }: { email: Pick<GoogleEmailRow, "received_at" | "subject"> }) {
  return (
    <>
      Google&apos;s email of <DateTime value={email.received_at} relative={false} />
      {email.subject ? <>: &ldquo;{email.subject}&rdquo;</> : null}
    </>
  );
}

function NotFromGoogle() {
  return (
    <Alert>
      <TriangleAlertIcon className="text-warning" />
      <AlertTitle>Not from a Google address</AlertTitle>
      <AlertDescription>Check that this really is Google&apos;s email before relying on it, and say why in the note.</AlertDescription>
    </Alert>
  );
}

/* -------------------------------------------------------------------------- */
/* Confirm Google's decision                                                   */
/* -------------------------------------------------------------------------- */

const personName = (v: string | null | undefined) => (v ?? "").trim().toLowerCase().replace(/\s+/g, " ").replace(/\.+$/, "");

/**
 * The reviews ticked when the dialog opens: the matched part's reviews still waiting (none if that
 * part has none left, so nothing from another part is ticked by itself); without a part, the
 * reviewer the email names; otherwise every waiting review of the order. A person checks them all.
 */
function preselect(email: GoogleEmailRow, items: readonly GoogleReportedItem[]): string[] {
  if (email.report) return items.filter((i) => i.report_id === email.report?.id).map((i) => i.id);
  const reviewer = personName(email.hints.reviewer_name);
  const named = reviewer ? items.filter((i) => personName(i.author_label) === reviewer) : [];
  return (named.length > 0 ? named : items).map((i) => i.id);
}

function ConfirmDialog({ email, items, onClose }: { email: GoogleEmailRow; items: readonly GoogleReportedItem[]; onClose: () => void }) {
  const suggested = suggestedOutcome(email.kind);
  const [outcome, setOutcome] = useState<"removed" | "stays_online" | "">(suggested ?? "");
  const [selected, setSelected] = useState<string[]>(() => preselect(email, items));
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState<Record<string, string | undefined>>({});
  const [pending, start] = useTransition();
  const noteRequired = !email.google_sender || (outcome !== "" && outcome !== suggested);
  const count = selected.length;

  const submit = () =>
    start(async () => {
      if (outcome === "") {
        setErrors({ outcome: "Choose what Google decided." });
        return;
      }
      if (noteRequired && note.trim().length < 10) {
        setErrors({ note: "Say what Google's email says (at least 10 characters)." });
        return;
      }
      const r = await confirmGoogleReportEmail({ emailId: email.id, itemIds: selected, outcome, note: note.trim() || undefined });
      if (r.ok) {
        toast.success(`Google's decision recorded for ${r.data.items} review${r.data.items === 1 ? "" : "s"}.`, {
          description: outcome === "removed" ? "Removed reviews are invoiced from the order." : "Reviews that stay online are free.",
        });
        onClose();
        return;
      }
      setErrors({ itemIds: errorOf(r, "itemIds"), outcome: errorOf(r, "outcome"), note: errorOf(r, "note"), form: r.fieldErrors ? undefined : r.error });
    });

  return (
    <ActionDialog
      wide
      title="Confirm Google's decision"
      description={<EmailLine email={email} />}
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={pending} disabled={items.length === 0 || count === 0}>
            {pending ? "Recording…" : `Record for ${count} review${count === 1 ? "" : "s"}`}
          </Button>
        </>
      }
    >
      {!email.google_sender ? <NotFromGoogle /> : null}
      <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-surface-100 px-3 py-2.5 text-sm">
        <GoogleKindBadge kind={email.kind} prefix />
        <span className="text-foreground-lighter">
          {email.order ? `${email.order.order_label}${email.order.business_name ? ` · ${email.order.business_name}` : ""}` : ""}
          {email.report ? ` · part ${email.report.part}` : ""}
          {email.references.length > 0 ? ` · ref ${email.references.join(", ")}` : ""}
        </span>
        {email.reasons.length > 0 ? <p className="w-full text-xs text-foreground-lighter">Read as: {email.reasons.join("; ")}.</p> : null}
      </div>

      <Field data-invalid={Boolean(errors.outcome)}>
        <FieldLabel htmlFor={`ge-outcome-${email.id}`}>What Google decided</FieldLabel>
        <Select value={outcome} onValueChange={(v) => setOutcome(v as "removed" | "stays_online")}>
          <SelectTrigger id={`ge-outcome-${email.id}`} className="w-full">
            <SelectValue placeholder="Choose Google's decision" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="removed">Removed (charged)</SelectItem>
            <SelectItem value="stays_online">Stays online (free)</SelectItem>
          </SelectContent>
        </Select>
        {suggested ? (
          <FieldDescription>
            The CRM read &ldquo;{suggested === "removed" ? "removed" : "kept"}&rdquo;. Check the email; choosing otherwise needs a note.
          </FieldDescription>
        ) : (
          <FieldDescription>The CRM could not read a decision in this email: read it, then choose and explain in the note.</FieldDescription>
        )}
        <FieldError errors={errors.outcome ? [{ message: errors.outcome }] : []} />
      </Field>

      <Field data-invalid={Boolean(errors.itemIds)}>
        <FieldLabel>Reviews Google decided</FieldLabel>
        {items.length === 0 ? (
          <p className="rounded-md border border-dashed px-3 py-4 text-center text-sm text-foreground-lighter">
            No review of this order is waiting for Google&apos;s decision any more. Dismiss the email if it is a duplicate.
          </p>
        ) : (
          <div className="max-h-56 space-y-2 overflow-y-auto rounded-md border p-3">
            {items.map((i) => (
              <label key={i.id} className="flex items-start gap-2 text-sm">
                <Checkbox
                  checked={selected.includes(i.id)}
                  onCheckedChange={(v) => setSelected((s) => (v ? [...s, i.id] : s.filter((x) => x !== i.id)))}
                />
                <span>
                  {reportedReviewLabel(i)}
                  {email.report && i.report_id === email.report.id ? (
                    <span className="text-foreground-lighter"> · in part {email.report.part}</span>
                  ) : null}
                </span>
              </label>
            ))}
          </div>
        )}
        <FieldDescription>Only reviews reported to Google and still waiting for its decision can be confirmed.</FieldDescription>
        <FieldError errors={errors.itemIds ? [{ message: errors.itemIds }] : []} />
      </Field>

      <Field data-invalid={Boolean(errors.note)}>
        <FieldLabel htmlFor={`ge-note-${email.id}`}>Note{noteRequired ? "" : " (optional)"}</FieldLabel>
        <Textarea id={`ge-note-${email.id}`} rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
        <FieldDescription>Saved with each review as the evidence, after the email&apos;s date, subject and reference.</FieldDescription>
        <FieldError errors={errors.note ? [{ message: errors.note }] : []} />
      </Field>
      {errors.form ? <p className="text-sm text-destructive">{errors.form}</p> : null}
    </ActionDialog>
  );
}

/* -------------------------------------------------------------------------- */
/* Assign to a report                                                          */
/* -------------------------------------------------------------------------- */

function Hints({ email }: { email: GoogleEmailRow }) {
  const facts = [
    email.hints.business_name ? ["Business", email.hints.business_name] : null,
    email.hints.reviewer_name ? ["Reviewer", email.hints.reviewer_name] : null,
    email.references.length > 0 ? ["Reference", email.references.join(", ")] : null,
  ].filter((f): f is [string, string] => f !== null);
  if (facts.length === 0) return <p className="text-sm text-foreground-lighter">The email names no business, reviewer or reference.</p>;
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 rounded-lg border bg-surface-100 px-3 py-2.5 text-sm">
      {facts.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="text-foreground-lighter">{k}</dt>
          <dd className="min-w-0 break-words text-foreground">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

function AssignDialog({ email, reports, onClose }: { email: GoogleEmailRow; reports: readonly GoogleOpenReport[]; onClose: () => void }) {
  const [reportId, setReportId] = useState(email.report?.id ?? "");
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const submit = () =>
    start(async () => {
      const r = await assignGoogleReportEmail({ emailId: email.id, reportId });
      if (r.ok) {
        toast.success("Email assigned. Confirm Google's decision when you are ready.");
        onClose();
      } else setError(errorOf(r, "reportId") ?? r.error);
    });
  return (
    <ActionDialog
      title="Assign to a report"
      description={<EmailLine email={email} />}
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={pending} disabled={reports.length === 0 || reportId === ""}>
            {pending ? "Assigning…" : "Assign"}
          </Button>
        </>
      }
    >
      <Hints email={email} />
      <Field data-invalid={Boolean(error)}>
        <FieldLabel htmlFor={`ge-report-${email.id}`}>Report to Google</FieldLabel>
        {reports.length === 0 ? (
          <p className="text-sm text-foreground-lighter">No open order has a report to Google yet.</p>
        ) : (
          <Select value={reportId} onValueChange={setReportId}>
            <SelectTrigger id={`ge-report-${email.id}`} className="w-full">
              <SelectValue placeholder="Choose the order and part" />
            </SelectTrigger>
            <SelectContent>
              {reports.map((r) => (
                <SelectItem key={r.id} value={r.id}>
                  {r.order_label} · {r.business_name ?? "Unknown business"} · part {r.part}
                  {r.google_reference ? ` · ${r.google_reference}` : ""} ({r.waiting} waiting)
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        <FieldDescription>Parts of open orders, newest report first. Reports are made by hand through Google&apos;s forms.</FieldDescription>
        <FieldError errors={error ? [{ message: error }] : []} />
      </Field>
    </ActionDialog>
  );
}

/* -------------------------------------------------------------------------- */
/* Dismiss                                                                     */
/* -------------------------------------------------------------------------- */

function DismissDialog({ email, onClose }: { email: GoogleEmailRow; onClose: () => void }) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const submit = () =>
    start(async () => {
      if (reason.trim().length < 3) {
        setError("Say why (at least 3 characters).");
        return;
      }
      const r = await dismissGoogleReportEmail({ emailId: email.id, reason: reason.trim() });
      if (r.ok) {
        toast.success("Email dismissed. No review changed.");
        onClose();
      } else setError(errorOf(r, "reason") ?? r.error);
    });
  return (
    <ActionDialog
      title="Dismiss this email"
      description="It leaves the to-do list and changes no review. Use it for duplicates and emails that are not about our reports."
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" variant="destructive" loading={pending}>
            {pending ? "Dismissing…" : "Dismiss"}
          </Button>
        </>
      }
    >
      <Field data-invalid={Boolean(error)}>
        <FieldLabel htmlFor={`ge-dismiss-${email.id}`}>Why</FieldLabel>
        <Textarea id={`ge-dismiss-${email.id}`} rows={3} value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
        <FieldError errors={error ? [{ message: error }] : []} />
      </Field>
    </ActionDialog>
  );
}

/* -------------------------------------------------------------------------- */
/* Save reference                                                              */
/* -------------------------------------------------------------------------- */

function ReferenceDialog({ email, onClose }: { email: GoogleEmailRow; onClose: () => void }) {
  const [reference, setReference] = useState(email.references[0] ?? "");
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const submit = () =>
    start(async () => {
      const r = await saveGoogleReferenceFromEmail({ emailId: email.id, reference });
      if (r.ok) {
        toast.success(`Reference ${reference} saved on part ${email.report?.part}.`);
        onClose();
      } else setError(errorOf(r, "reference") ?? r.error);
    });
  return (
    <ActionDialog
      title="Save Google's reference"
      description={`On part ${email.report?.part} of ${email.order?.order_label ?? "the order"}. Later emails with it match the report at once.`}
      onClose={onClose}
      onSubmit={submit}
      footer={
        <>
          <Button type="button" variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" loading={pending} disabled={reference === ""}>
            {pending ? "Saving…" : "Save reference"}
          </Button>
        </>
      }
    >
      <Field data-invalid={Boolean(error)}>
        <FieldLabel htmlFor={`ge-ref-${email.id}`}>Reference in the email</FieldLabel>
        <Select value={reference} onValueChange={setReference}>
          <SelectTrigger id={`ge-ref-${email.id}`} className="w-full font-mono">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {email.references.map((ref) => (
              <SelectItem key={ref} value={ref} className="font-mono">
                {ref}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <FieldError errors={error ? [{ message: error }] : []} />
      </Field>
    </ActionDialog>
  );
}

/* -------------------------------------------------------------------------- */
/* View the email (plain text only)                                            */
/* -------------------------------------------------------------------------- */

function ViewDialog({ email, onClose }: { email: GoogleEmailRow; onClose: () => void }) {
  const [body, setBody] = useState<GoogleEmailBody | null>(null);
  const [error, setError] = useState<string>();
  useEffect(() => {
    let cancelled = false;
    void getGoogleEmailBody(email.id).then((r) => {
      if (cancelled) return;
      if (r.ok) setBody(r.data);
      else setError(r.error);
    });
    return () => {
      cancelled = true;
    };
  }, [email.id]);
  return (
    <ActionDialog
      wide
      title={email.subject || "Google's email"}
      description={
        <>
          From <span className="font-mono">{email.from_address}</span> · received <DateTime value={email.received_at} relative={false} />
        </>
      }
      onClose={onClose}
      footer={
        <Button type="button" variant="outline" onClick={onClose}>
          Close
        </Button>
      }
    >
      {!email.google_sender ? <NotFromGoogle /> : null}
      <div className="flex flex-wrap items-center gap-2 text-xs text-foreground-lighter">
        <GoogleKindBadge kind={email.kind} prefix />
        {email.references.map((ref) => (
          <span key={ref} className="inline-flex items-center gap-1 font-mono text-foreground-light">
            <HashIcon className="size-3" aria-hidden />
            {ref}
          </span>
        ))}
        {email.report ? (
          <span>
            {email.order?.order_label} · part {email.report.part} ({channelLabel(email.report.channel)})
          </span>
        ) : null}
      </div>
      {email.reasons.length > 0 ? <p className="text-xs text-foreground-lighter">Read as: {email.reasons.join("; ")}.</p> : null}
      <div className="max-h-[50vh] overflow-y-auto rounded-lg border bg-surface-100 p-3">
        {body ? (
          <pre className="font-sans text-[13px] leading-relaxed break-words whitespace-pre-wrap text-foreground">
            {body.body_text?.trim() || "This email has no text."}
          </pre>
        ) : error ? (
          <p className="text-sm text-destructive">{error}</p>
        ) : (
          <div className="flex items-center gap-2 py-6 text-sm text-foreground-lighter">
            <Spinner /> Loading the email…
          </div>
        )}
      </div>
      <p className="text-xs text-foreground-lighter">Shown as plain text. Links in it are never opened by the CRM.</p>
    </ActionDialog>
  );
}
