"use client";

import { ArchiveXIcon, CheckCheckIcon, CheckIcon, CircleCheckIcon, FileSpreadsheetIcon, LinkIcon, UploadIcon } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { ReasonDialog } from "@/components/common/reason-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { MAX_STATEMENT_BYTES, parseStatement, type StatementRow } from "@/lib/finance/statement-csv";
import { formatAudCents } from "@/lib/money";
import { importBankStatement, recordManualPayment, resolveBankTransaction } from "@/server/actions/finance";

export interface InvoiceChoice {
  id: string;
  label: string;
  outstanding_cents: number;
  status: string;
}

const choiceLabel = (c: InvoiceChoice) => `${c.label} · ${formatAudCents(c.outstanding_cents)} outstanding`;

/**
 * Statement import (FINANCIAL_LOGIC.md §5). The browser parses the file only
 * to preview it; the server parses it again and the database de-duplicates
 * the lines and reconciles them in a background job.
 */
export function StatementImportForm() {
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [preview, setPreview] = useState<{ rows: StatementRow[]; skipped: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const choose = async (input: HTMLInputElement) => {
    setError(null);
    setPreview(null);
    setFile(null);
    const chosen = input.files?.[0];
    if (!chosen) return;
    if (chosen.size > MAX_STATEMENT_BYTES) {
      setError(`The file is larger than ${Math.floor(MAX_STATEMENT_BYTES / 1000)} KB. Split the statement.`);
      return;
    }
    const text = await chosen.text();
    const parsed = parseStatement(text);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }
    setFile({ name: chosen.name, text });
    setPreview({ rows: parsed.rows, skipped: parsed.skipped });
  };

  const credits = preview?.rows.filter((r) => r.amount_cents > 0) ?? [];
  const creditTotal = credits.reduce((sum, r) => sum + r.amount_cents, 0);

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        if (!file) return;
        start(async () => {
          const r = await importBankStatement({ fileName: file.name, text: file.text });
          if (r.ok) {
            toast.success(
              `Imported ${r.data.imported} of ${r.data.rows} transactions${r.data.duplicates ? ` (${r.data.duplicates} already imported)` : ""}. Matching runs in the background.`,
            );
            setFile(null);
            setPreview(null);
          } else {
            setError(r.error);
          }
        });
      }}
    >
      <Field>
        <FieldLabel htmlFor="statement-file">Bank statement (CSV)</FieldLabel>
        <Input id="statement-file" type="file" accept=".csv,text/csv" onChange={(e) => void choose(e.currentTarget)} />
        <FieldDescription>
          Export transactions from online banking as CSV. A header row with Date and Amount (or Debit and Credit) works best; Description,
          Reference and Payer columns improve matching. Re-importing the same statement does not duplicate lines.
        </FieldDescription>
      </Field>
      {preview ? (
        <p className="flex items-start gap-2 rounded-md border bg-surface-100 px-3 py-2 text-sm">
          <FileSpreadsheetIcon className="mt-0.5 size-4 shrink-0 text-foreground-lighter" aria-hidden />
          <span>
            {preview.rows.length} transactions read: {credits.length} credits totalling {formatAudCents(creditTotal)}
            {preview.skipped ? `, ${preview.skipped} rows without an amount skipped` : ""}.
          </span>
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <Button type="submit" disabled={pending || !file} loading={pending}>
        <UploadIcon /> {pending ? "Importing…" : "Import statement"}
      </Button>
    </form>
  );
}

function InvoiceSelect({ id, choices, value, onChange }: { id: string; choices: InvoiceChoice[]; value: string; onChange: (v: string) => void }) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger id={id} aria-label="Invoice">
        <SelectValue placeholder="Choose an invoice" />
      </SelectTrigger>
      <SelectContent>
        {choices.map((c) => (
          <SelectItem key={c.id} value={c.id}>
            {choiceLabel(c)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

const today = () => new Date().toISOString().slice(0, 10);

/** A payment visible on the bank statement but not imported. Evidence is a statement line, never a customer's email. */
export function ManualPaymentForm({ choices }: { choices: InvoiceChoice[] }) {
  const unpaid = choices.filter((c) => c.status !== "paid" && c.outstanding_cents > 0);
  const [values, setValues] = useState({ invoiceId: "", amount: "", date: today(), evidenceReference: "", note: "" });
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const set = (key: keyof typeof values) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setValues((v) => ({ ...v, [key]: e.target.value }));

  if (unpaid.length === 0) {
    return (
      <p className="flex items-center gap-2 text-sm text-foreground-light">
        <CircleCheckIcon className="size-4 shrink-0 text-foreground-lighter" aria-hidden />
        No issued invoices are waiting for payment.
      </p>
    );
  }
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          setErrors({});
          setError(null);
          const r = await recordManualPayment(values);
          if (r.ok) {
            toast.success("Payment recorded and allocated.");
            setValues({ invoiceId: "", amount: "", date: today(), evidenceReference: "", note: "" });
          } else {
            setErrors(r.fieldErrors ?? {});
            setError(r.error);
          }
        });
      }}
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <Field data-invalid={Boolean(errors.invoiceId)} className="sm:col-span-3">
          <FieldLabel htmlFor="manual-invoice">Invoice</FieldLabel>
          <InvoiceSelect id="manual-invoice" choices={unpaid} value={values.invoiceId} onChange={(v) => setValues((s) => ({ ...s, invoiceId: v }))} />
          <FieldError>{errors.invoiceId?.[0]}</FieldError>
        </Field>
        <Field data-invalid={Boolean(errors.amount)}>
          <FieldLabel htmlFor="manual-amount">Amount (AUD)</FieldLabel>
          <Input id="manual-amount" inputMode="decimal" value={values.amount} onChange={set("amount")} />
          <FieldError>{errors.amount?.[0]}</FieldError>
        </Field>
        <Field data-invalid={Boolean(errors.date)}>
          <FieldLabel htmlFor="manual-date">Date received</FieldLabel>
          <Input id="manual-date" type="date" value={values.date} onChange={set("date")} />
          <FieldError>{errors.date?.[0]}</FieldError>
        </Field>
        <Field data-invalid={Boolean(errors.evidenceReference)}>
          <FieldLabel htmlFor="manual-evidence">Statement line</FieldLabel>
          <Input id="manual-evidence" maxLength={300} value={values.evidenceReference} onChange={set("evidenceReference")} />
          <FieldError>{errors.evidenceReference?.[0]}</FieldError>
        </Field>
      </div>
      <FieldDescription>
        Identify the line on the bank statement (date, description, bank reference). A remittance advice or a customer&apos;s email is not
        evidence of payment.
      </FieldDescription>
      <Field data-invalid={Boolean(errors.note)}>
        <FieldLabel htmlFor="manual-note">Note (optional)</FieldLabel>
        <Textarea id="manual-note" rows={2} maxLength={1000} value={values.note} onChange={set("note")} />
      </Field>
      {error && Object.keys(errors).length === 0 ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <Button type="submit" disabled={pending} loading={pending}>
        <CheckIcon /> {pending ? "Recording…" : "Record payment"}
      </Button>
    </form>
  );
}

export function ConfirmProposalButton({ transactionId, invoiceId, label }: { transactionId: string; invoiceId: string; label: string }) {
  return (
    <ReasonDialog
      trigger={
        <Button size="sm">
          <CheckIcon /> Confirm {label}
        </Button>
      }
      title="Confirm the match"
      description={`The payer and amount match ${label}, but the payment has no invoice reference. Confirm only if you are satisfied it pays this invoice.`}
      confirmLabel="Allocate"
      reasonLabel="Note"
      required={false}
      minLength={0}
      onConfirm={async (note) => {
        const r = await resolveBankTransaction({ transactionId, action: "allocate", invoiceId, note });
        if (r.ok) toast.success("Payment allocated.");
        return r;
      }}
    />
  );
}

export function AllocateDialog({ transactionId, remainingCents, choices }: { transactionId: string; remainingCents: number; choices: InvoiceChoice[] }) {
  const [open, setOpen] = useState(false);
  const [invoiceId, setInvoiceId] = useState("");
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const refund = remainingCents < 0;
  const options = refund ? choices.filter((c) => c.status === "paid" || c.status === "partially_paid") : choices.filter((c) => c.status !== "paid");
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline">
          <LinkIcon /> Allocate
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault();
            start(async () => {
              setErrors({});
              setError(null);
              const r = await resolveBankTransaction({ transactionId, action: "allocate", invoiceId, amount, note });
              if (r.ok) {
                toast.success(refund ? "Refund allocated." : "Payment allocated.");
                setOpen(false);
              } else {
                setErrors(r.fieldErrors ?? {});
                setError(r.error);
              }
            });
          }}
        >
          <DialogHeader>
            <DialogTitle>{refund ? "Allocate a refund" : "Allocate this payment"}</DialogTitle>
            <DialogDescription>
              {formatAudCents(remainingCents)} is unallocated. {refund ? "A refund reduces what the invoice was paid." : "Choose the invoice it pays."}
            </DialogDescription>
          </DialogHeader>
          <Field data-invalid={Boolean(errors.invoiceId)}>
            <FieldLabel htmlFor={`alloc-invoice-${transactionId}`}>Invoice</FieldLabel>
            <InvoiceSelect id={`alloc-invoice-${transactionId}`} choices={options} value={invoiceId} onChange={setInvoiceId} />
            <FieldError>{errors.invoiceId?.[0]}</FieldError>
          </Field>
          <Field data-invalid={Boolean(errors.amount)}>
            <FieldLabel htmlFor={`alloc-amount-${transactionId}`}>Amount (optional)</FieldLabel>
            <Input id={`alloc-amount-${transactionId}`} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
            <FieldDescription>Leave empty to allocate the whole remaining amount{refund ? " (enter refunds as negative amounts)" : ""}.</FieldDescription>
            <FieldError>{errors.amount?.[0]}</FieldError>
          </Field>
          <Field>
            <FieldLabel htmlFor={`alloc-note-${transactionId}`}>Note (optional)</FieldLabel>
            <Textarea id={`alloc-note-${transactionId}`} rows={2} maxLength={1000} value={note} onChange={(e) => setNote(e.target.value)} />
          </Field>
          {error && Object.keys(errors).length === 0 ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={pending} loading={pending}>
              {pending ? "Allocating…" : "Allocate"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function SettleOrDismiss({ transactionId, canSettle, canDismiss }: { transactionId: string; canSettle: boolean; canDismiss: boolean }) {
  const act = (action: "settle" | "dismiss", success: string) => async (note: string | undefined) => {
    const r = await resolveBankTransaction({ transactionId, action, note });
    if (r.ok) toast.success(success);
    return r;
  };
  return (
    <>
      {canSettle ? (
        <ReasonDialog
          trigger={
            <Button size="sm" variant="outline">
              <CheckCheckIcon /> Settle
            </Button>
          }
          title="Settle the unallocated amount"
          description="Use this when the rest of the payment was refunded or credited outside the system. Say how."
          confirmLabel="Settle"
          required
          minLength={5}
          onConfirm={act("settle", "Transaction settled.")}
        />
      ) : null}
      {canDismiss ? (
        <ReasonDialog
          trigger={
            <Button size="sm" variant="outline">
              <ArchiveXIcon /> Dismiss
            </Button>
          }
          title="Dismiss this transaction"
          description="For lines that are not customer payments (bank fees, transfers between accounts). The line stays on record."
          confirmLabel="Dismiss"
          required
          minLength={5}
          destructive
          onConfirm={act("dismiss", "Transaction dismissed.")}
        />
      ) : null}
    </>
  );
}
