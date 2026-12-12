"use client";

import {
  BotIcon,
  CheckCheckIcon,
  CheckIcon,
  FileSignatureIcon,
  HandshakeIcon,
  PencilIcon,
  RotateCcwIcon,
  SendIcon,
  SparklesIcon,
  TagsIcon,
  ThumbsDownIcon,
  XIcon,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { ReasonDialog } from "@/components/common/reason-dialog";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { formatAud } from "@/lib/commercial/pricing";
import type { PriceOptionRow } from "@/lib/data/queries";
import {
  approveAiDecision,
  createAgreement,
  createStaffQuote,
  rejectAiDecision,
  requestAiDraft,
  sendAgreement,
  startNegotiation,
  updateNegotiation,
} from "@/server/actions/negotiations";

export function StartNegotiationButton({ conversationId }: { conversationId: string }) {
  const [pending, start] = useTransition();
  const router = useRouter();
  return (
    <Button
      variant="outline"
      disabled={pending}
      onClick={() =>
        start(async () => {
          const r = await startNegotiation(conversationId);
          if (!r.ok) toast.error(r.error);
          else {
            toast.success("Negotiation started. Marketing sequences for this business stopped.");
            router.push(`/negotiations/${r.data}`);
          }
        })
      }
    >
      <HandshakeIcon /> Start negotiation
    </Button>
  );
}

export function RequestDraftButton({ negotiationId }: { negotiationId: string }) {
  const [pending, start] = useTransition();
  return (
    <Button
      variant="outline"
      disabled={pending}
      onClick={() =>
        start(async () => {
          const r = await requestAiDraft(negotiationId);
          if (r.ok) toast.success("AI draft requested. It appears here once the worker has run.");
          else toast.error(r.error);
        })
      }
    >
      <BotIcon /> Request AI draft
    </Button>
  );
}

export function NegotiationStatusActions({ negotiationId, status }: { negotiationId: string; status: string }) {
  const act = (action: "resolve" | "decline" | "reopen") => async (reason: string | undefined) => {
    const r = await updateNegotiation({ negotiationId, action, reason });
    if (r.ok) toast.success("Negotiation updated.");
    return r;
  };
  const closed = status === "accepted" || status === "declined";
  return (
    <>
      {status === "escalated" ? (
        <ReasonDialog
          trigger={
            <Button variant="outline">
              <CheckCheckIcon /> Resolve escalation
            </Button>
          }
          title="Resolve the escalation"
          description="Say what was done. The negotiation returns to active and AI drafts may be requested again."
          confirmLabel="Resolve"
          required
          onConfirm={act("resolve")}
        />
      ) : null}
      {status === "expired" ? (
        <ReasonDialog
          trigger={
            <Button variant="outline">
              <RotateCcwIcon /> Reopen
            </Button>
          }
          title="Reopen the negotiation"
          description="The quote expired. Reopen to send a new one."
          confirmLabel="Reopen"
          required
          onConfirm={act("reopen")}
        />
      ) : null}
      {!closed ? (
        <ReasonDialog
          trigger={
            <Button variant="outline">
              <ThumbsDownIcon /> Mark declined
            </Button>
          }
          title="Mark the negotiation declined"
          description="Use this when the business says no. Nothing is sent to them."
          confirmLabel="Mark declined"
          required
          destructive
          onConfirm={act("decline")}
        />
      ) : null}
    </>
  );
}

/** Approve (optionally edited), or reject, an AI draft. Edits pass the same text rules as the model. */
export function DecisionActions({ decisionId, text, canSend }: { decisionId: string; text: string; canSend: boolean }) {
  const [editing, setEditing] = useState(false);
  const [body, setBody] = useState(text);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const send = () =>
    start(async () => {
      setError(null);
      const r = await approveAiDecision({ decisionId, text: editing ? body : undefined });
      if (r.ok) {
        toast.success("Reply queued. The quote block is added for quote intents.");
        setEditing(false);
      } else setError(r.fieldErrors?.text?.join(" ") ?? r.error);
    });
  return (
    <div className="space-y-2">
      {editing ? (
        <Field data-invalid={Boolean(error)}>
          <FieldLabel htmlFor={`edit-${decisionId}`}>Edited reply</FieldLabel>
          <Textarea id={`edit-${decisionId}`} rows={8} maxLength={15000} value={body} onChange={(e) => setBody(e.target.value)} />
          <FieldDescription>Do not type prices or percentages other than the chosen option&apos;s; the quote block is added for you.</FieldDescription>
          <FieldError>{error}</FieldError>
        </Field>
      ) : error ? (
        <p className="text-sm text-destructive">{error}</p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {canSend ? (
          <Button size="sm" disabled={pending} onClick={send}>
            <CheckIcon /> {editing ? "Send edited reply" : "Approve and send"}
          </Button>
        ) : null}
        {canSend ? (
          <Button size="sm" variant="outline" onClick={() => setEditing((v) => !v)}>
            <PencilIcon /> {editing ? "Cancel edit" : "Edit"}
          </Button>
        ) : null}
        <ReasonDialog
          trigger={
            <Button size="sm" variant="outline">
              <XIcon /> Reject
            </Button>
          }
          title="Reject this AI decision"
          description="Nothing is sent. The reason is kept with the decision for review of the AI's behaviour."
          confirmLabel="Reject"
          required
          onConfirm={async (reason) => {
            const r = await rejectAiDecision({ decisionId, reason });
            if (r.ok) toast.success("Rejected.");
            return r;
          }}
        />
      </div>
    </div>
  );
}

export function StaffQuoteForm({
  negotiationId,
  ladder,
  canSpecial,
}: {
  negotiationId: string;
  ladder: PriceOptionRow[];
  canSpecial: boolean;
}) {
  const [mode, setMode] = useState<"ladder" | "special">("ladder");
  const [optionId, setOptionId] = useState(ladder[0]?.id ?? "");
  const [quantity, setQuantity] = useState(String(ladder[0]?.quantity ?? 1));
  const [unitPrice, setUnitPrice] = useState("");
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState("");
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    start(async () => {
      setErrors({});
      setFormError(null);
      const r = await createStaffQuote({ negotiationId, mode, optionId, quantity, unitPrice, reason, message });
      if (r.ok) {
        toast.success("Quote sent. The conversation is now handled by a person.");
        setMessage("");
      } else {
        setErrors(r.fieldErrors ?? {});
        setFormError(r.error);
      }
    });
  };
  return (
    <form onSubmit={submit} className="space-y-3">
      {canSpecial ? (
        <div className="flex gap-2">
          <Button type="button" size="sm" variant={mode === "ladder" ? "default" : "outline"} onClick={() => setMode("ladder")}>
            <TagsIcon /> Price option
          </Button>
          <Button type="button" size="sm" variant={mode === "special" ? "default" : "outline"} onClick={() => setMode("special")}>
            <SparklesIcon /> Special price
          </Button>
        </div>
      ) : null}
      {mode === "ladder" ? (
        <Field data-invalid={Boolean(errors.optionId)}>
          <FieldLabel>Option</FieldLabel>
          <Select value={optionId} onValueChange={setOptionId}>
            <SelectTrigger aria-label="Option">
              <SelectValue placeholder="Choose an option" />
            </SelectTrigger>
            <SelectContent>
              {ladder.map((o) => (
                <SelectItem key={o.id} value={o.id}>
                  {o.label}: {o.quantity} × {formatAud(o.unit_price_cents)} = {formatAud(o.total_cents)} incl. GST
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {ladder.length === 0 ? <FieldDescription>No options: activate a pricing version and confirm reviews first.</FieldDescription> : null}
          <FieldError>{errors.optionId?.[0]}</FieldError>
        </Field>
      ) : (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field data-invalid={Boolean(errors.quantity)}>
            <FieldLabel htmlFor="sq-qty">Reviews</FieldLabel>
            <Input id="sq-qty" inputMode="numeric" value={quantity} onChange={(e) => setQuantity(e.target.value)} />
            <FieldError>{errors.quantity?.[0]}</FieldError>
          </Field>
          <Field data-invalid={Boolean(errors.unitPrice)}>
            <FieldLabel htmlFor="sq-price">Unit price (A$, ex GST)</FieldLabel>
            <Input id="sq-price" inputMode="decimal" value={unitPrice} onChange={(e) => setUnitPrice(e.target.value)} />
            <FieldError>{errors.unitPrice?.[0]}</FieldError>
          </Field>
          <Field className="sm:col-span-2" data-invalid={Boolean(errors.reason)}>
            <FieldLabel htmlFor="sq-reason">Why this price</FieldLabel>
            <Textarea id="sq-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
            <FieldDescription>Special prices are recorded with your approval and the reason.</FieldDescription>
            <FieldError>{errors.reason?.[0]}</FieldError>
          </Field>
        </div>
      )}
      <Field data-invalid={Boolean(errors.message)}>
        <FieldLabel htmlFor="sq-msg">Message (optional)</FieldLabel>
        <Textarea id="sq-msg" rows={3} maxLength={10000} value={message} onChange={(e) => setMessage(e.target.value)} />
        <FieldDescription>The quote block with the amounts, GST and validity is added below your message.</FieldDescription>
        <FieldError>{errors.message?.[0]}</FieldError>
      </Field>
      {formError && Object.keys(errors).length === 0 ? <p className="text-sm text-destructive">{formError}</p> : null}
      <Button type="submit" disabled={pending}>
        <SendIcon /> {pending ? "Sending…" : "Send quote"}
      </Button>
    </form>
  );
}

export function CreateAgreementForm({
  quotes,
  contacts,
}: {
  quotes: { id: string; label: string }[];
  contacts: { id: string; label: string }[];
}) {
  const [quotationId, setQuotationId] = useState(quotes[0]?.id ?? "");
  const [contactId, setContactId] = useState(contacts[0]?.id ?? "");
  const [scope, setScope] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const router = useRouter();
  if (quotes.length === 0) return <p className="text-sm text-foreground-light">Send a quote first; agreements are made from a current quote.</p>;
  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          setError(null);
          const r = await createAgreement({ quotationId, contactId, scope: scope || undefined });
          if (r.ok) {
            toast.success("Draft agreement prepared. Review it, then send the acceptance link.");
            router.push(`/agreements/${r.data}`);
          } else setError(r.error);
        });
      }}
    >
      <Field>
        <FieldLabel>Quote</FieldLabel>
        <Select value={quotationId} onValueChange={setQuotationId}>
          <SelectTrigger aria-label="Quote">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {quotes.map((q) => (
              <SelectItem key={q.id} value={q.id}>
                {q.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </Field>
      <Field>
        <FieldLabel>Representative</FieldLabel>
        <Select value={contactId} onValueChange={setContactId}>
          <SelectTrigger aria-label="Representative">
            <SelectValue placeholder="Choose a contact" />
          </SelectTrigger>
          <SelectContent>
            {contacts.map((c) => (
              <SelectItem key={c.id} value={c.id}>
                {c.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <FieldDescription>Authority is verified automatically only if their email domain matches the business website.</FieldDescription>
      </Field>
      <Field>
        <FieldLabel htmlFor="ag-scope">Scope (optional)</FieldLabel>
        <Textarea id="ag-scope" rows={2} maxLength={2000} value={scope} onChange={(e) => setScope(e.target.value)} />
      </Field>
      {error ? <p className="text-sm text-destructive">{error}</p> : null}
      <Button type="submit" disabled={pending || !contactId}>
        <FileSignatureIcon /> Prepare agreement
      </Button>
    </form>
  );
}

export function SendAgreementButton({ agreementId }: { agreementId: string }) {
  const [pending, start] = useTransition();
  return (
    <Button
      disabled={pending}
      onClick={() =>
        start(async () => {
          const r = await sendAgreement(agreementId);
          if (r.ok) toast.success("Acceptance link emailed to the representative.");
          else toast.error(r.error);
        })
      }
    >
      <SendIcon /> Send acceptance link
    </Button>
  );
}
