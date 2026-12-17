"use client";

import { SaveIcon, SendIcon } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { addOpportunityNote, updateLead } from "@/server/actions/opportunities";

const NOBODY = "nobody";

/** "2026-12-14T09:00" in the browser's time zone, for datetime-local inputs. */
function toLocalInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Owner and next action of a qualified lead. */
export function LeadEditor({
  opportunityId,
  ownerId,
  nextAction,
  nextActionDueAt,
  members,
}: {
  opportunityId: string;
  ownerId: string | null;
  nextAction: string | null;
  nextActionDueAt: string | null;
  members: { id: string; name: string }[];
}) {
  const [owner, setOwner] = useState(ownerId ?? NOBODY);
  const [action, setAction] = useState(nextAction ?? "");
  const [due, setDue] = useState(toLocalInput(nextActionDueAt));
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const save = () =>
    startTransition(async () => {
      setError(null);
      const result = await updateLead({
        opportunityId,
        ownerId: owner === NOBODY ? null : owner,
        nextAction: action,
        nextActionDueAt: due ? new Date(due).toISOString() : "",
      });
      if (result.ok) toast.success("Lead updated.");
      else setError(result.fieldErrors?.nextAction?.[0] ?? result.fieldErrors?.nextActionDueAt?.[0] ?? result.error);
    });
  return (
    <div className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field>
          <FieldLabel htmlFor="lead-owner">Owner</FieldLabel>
          <Select value={owner} onValueChange={setOwner}>
            <SelectTrigger id="lead-owner" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={NOBODY}>Nobody</SelectItem>
              {members.map((m) => (
                <SelectItem key={m.id} value={m.id}>
                  {m.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field>
          <FieldLabel htmlFor="lead-due">Next action due</FieldLabel>
          <Input id="lead-due" type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} />
        </Field>
      </div>
      <Field data-invalid={Boolean(error)}>
        <FieldLabel htmlFor="lead-action">Next action</FieldLabel>
        <Input id="lead-action" maxLength={300} value={action} onChange={(e) => setAction(e.target.value)} />
        <FieldError>{error}</FieldError>
      </Field>
      <Button variant="outline" onClick={save} disabled={pending} loading={pending}>
        <SaveIcon /> {pending ? "Saving…" : "Save lead"}
      </Button>
    </div>
  );
}

/** Append-only notes: written once, never edited. */
export function NoteForm({ opportunityId }: { opportunityId: string }) {
  const [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    startTransition(async () => {
      setError(null);
      const result = await addOpportunityNote({ opportunityId, body });
      if (result.ok) {
        setBody("");
        toast.success("Note added.");
      } else {
        setError(result.fieldErrors?.body?.[0] ?? result.error);
      }
    });
  };
  return (
    <form onSubmit={submit} className="space-y-2">
      <Field data-invalid={Boolean(error)}>
        <FieldLabel htmlFor="note-body" className="sr-only">
          Add a note
        </FieldLabel>
        <Textarea
          id="note-body"
          rows={2}
          maxLength={2000}
          placeholder="Add a note"
          value={body}
          onChange={(e) => setBody(e.target.value)}
        />
        <FieldError>{error}</FieldError>
      </Field>
      <Button type="submit" variant="outline" size="sm" disabled={pending || body.trim() === ""} loading={pending}>
        <SendIcon /> {pending ? "Adding…" : "Add note"}
      </Button>
    </form>
  );
}
