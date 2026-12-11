"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { DownloadIcon, PlusIcon, ShieldCheckIcon } from "lucide-react";
import { useState, useTransition } from "react";
import { Controller, useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import { DateTime } from "@/components/common/date-time";
import { ReasonDialog } from "@/components/common/reason-dialog";
import { StatusBadge, humanise } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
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
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import type { Contact } from "@/lib/data/queries";
import {
  addContactSchema,
  EXPRESS_EVIDENCE_KINDS,
  recordConsentSchema,
  type AddContactValues,
  type RecordConsentValues,
} from "@/lib/validation/schemas";
import {
  addBusinessContact,
  recordMarketingConsent,
  requestContactFetch,
  updateBusinessContact,
  verifyMarketingConsent,
  withdrawMarketingConsent,
} from "@/server/actions/contacts";

const ELIGIBILITY_TONE = { eligible: "ok", needs_review: "warning", ineligible: "neutral", suppressed: "critical" } as const;
const ELIGIBILITY_LABEL = { eligible: "Eligible", needs_review: "Needs verification", ineligible: "Not eligible", suppressed: "Suppressed" } as const;
const BASIS_LABEL: Record<string, string> = {
  express: "Express consent",
  inferred_existing_relationship: "Inferred: existing relationship",
  inferred_conspicuous_publication: "Inferred: conspicuous publication",
  none: "No consent",
};

function AddContactDialog({ businessId }: { businessId: string }) {
  const [open, setOpen] = useState(false);
  const form = useForm<AddContactValues>({
    resolver: zodResolver(addContactSchema),
    defaultValues: { businessId, kind: "email", value: "", displayName: "", roleTitle: "", source: "staff_entry", sourceDetail: "" },
  });
  const errors = form.formState.errors;
  const submit = form.handleSubmit(async (values) => {
    const r = await addBusinessContact(values);
    if (r.ok) {
      toast.success("Contact added. It cannot be emailed until consent evidence is recorded.");
      setOpen(false);
      form.reset();
    } else form.setError("value", { message: r.fieldErrors?.value?.[0] ?? r.error });
  });
  return (
    <Dialog open={open} onOpenChange={(o) => (setOpen(o), o || form.reset())}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          <PlusIcon /> Add contact
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Add a contact</DialogTitle>
            <DialogDescription>Record where it came from. A published address is never consent to email it.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-3 sm:grid-cols-[8rem_1fr]">
            <Field>
              <FieldLabel htmlFor="c-kind">Kind</FieldLabel>
              <Controller
                control={form.control}
                name="kind"
                render={({ field }) => (
                  <Select value={field.value} onValueChange={field.onChange}>
                    <SelectTrigger id="c-kind" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="email">Email</SelectItem>
                      <SelectItem value="phone">Phone</SelectItem>
                    </SelectContent>
                  </Select>
                )}
              />
            </Field>
            <Field data-invalid={Boolean(errors.value)}>
              <FieldLabel htmlFor="c-value">Address or number</FieldLabel>
              <Input id="c-value" autoComplete="off" {...form.register("value")} />
              <FieldError errors={[errors.value]} />
            </Field>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="c-name">Name (optional)</FieldLabel>
              <Input id="c-name" {...form.register("displayName")} />
            </Field>
            <Field>
              <FieldLabel htmlFor="c-role">Role (optional)</FieldLabel>
              <Input id="c-role" {...form.register("roleTitle")} />
            </Field>
          </div>
          <Field>
            <FieldLabel htmlFor="c-source">Source</FieldLabel>
            <Controller
              control={form.control}
              name="source"
              render={({ field }) => (
                <Select value={field.value} onValueChange={field.onChange}>
                  <SelectTrigger id="c-source" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="staff_entry">Entered by staff</SelectItem>
                    <SelectItem value="customer_supplied">Supplied by the customer</SelectItem>
                  </SelectContent>
                </Select>
              )}
            />
          </Field>
          <Field data-invalid={Boolean(errors.sourceDetail)}>
            <FieldLabel htmlFor="c-detail">Where it came from</FieldLabel>
            <Textarea id="c-detail" rows={2} {...form.register("sourceDetail")} />
            <FieldDescription>Never from address-harvesting software or harvested lists.</FieldDescription>
            <FieldError errors={[errors.sourceDetail]} />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={form.formState.isSubmitting}>
              Add
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ConsentDialog({ contact }: { contact: Contact }) {
  const [open, setOpen] = useState(false);
  const form = useForm<RecordConsentValues>({
    resolver: zodResolver(recordConsentSchema),
    defaultValues: { contactId: contact.id, basis: "express", evidenceKind: "form_submission", reference: "", url: "", capturedAt: "", note: "" },
  });
  const basis = useWatch({ control: form.control, name: "basis" });
  const errors = form.formState.errors;
  const submit = form.handleSubmit(async (values) => {
    const r = await recordMarketingConsent(values);
    if (r.ok) {
      toast.success("Consent evidence recorded.");
      setOpen(false);
      form.reset();
    } else form.setError("reference", { message: r.error });
  });
  return (
    <Dialog open={open} onOpenChange={(o) => (setOpen(o), o || form.reset())}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          Record consent
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Record consent evidence for {contact.value}</DialogTitle>
            <DialogDescription>
              The burden of proving consent is on us. Record what the recipient did, not what we assume. Inferred consent needs a
              second person to verify it.
            </DialogDescription>
          </DialogHeader>
          <Field>
            <FieldLabel htmlFor="k-basis">Basis</FieldLabel>
            <Controller
              control={form.control}
              name="basis"
              render={({ field }) => (
                <Select value={field.value} onValueChange={field.onChange}>
                  <SelectTrigger id="k-basis" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {Object.entries(BASIS_LABEL).map(([k, label]) => (
                      <SelectItem key={k} value={k}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            />
          </Field>
          {basis === "express" ? (
            <Field data-invalid={Boolean(errors.evidenceKind)}>
              <FieldLabel htmlFor="k-kind">Evidence</FieldLabel>
              <Controller
                control={form.control}
                name="evidenceKind"
                render={({ field }) => (
                  <Select value={field.value} onValueChange={field.onChange}>
                    <SelectTrigger id="k-kind" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {EXPRESS_EVIDENCE_KINDS.map((k) => (
                        <SelectItem key={k} value={k}>
                          {humanise(k)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              />
              <FieldError errors={[errors.evidenceKind]} />
            </Field>
          ) : null}
          {basis !== "none" ? (
            <div className="grid gap-3 sm:grid-cols-2">
              <Field data-invalid={Boolean(errors.reference)}>
                <FieldLabel htmlFor="k-ref">Reference</FieldLabel>
                <Input id="k-ref" placeholder="Form #, email date, call record…" {...form.register("reference")} />
                <FieldError errors={[errors.reference]} />
              </Field>
              <Field data-invalid={Boolean(errors.capturedAt)}>
                <FieldLabel htmlFor="k-date">Captured</FieldLabel>
                <Input id="k-date" type="datetime-local" {...form.register("capturedAt")} />
                <FieldError errors={[errors.capturedAt]} />
              </Field>
            </div>
          ) : null}
          {basis === "inferred_conspicuous_publication" ? (
            <>
              <Field data-invalid={Boolean(errors.url)}>
                <FieldLabel htmlFor="k-url">Where it is published</FieldLabel>
                <Input id="k-url" placeholder="https://…" {...form.register("url")} />
                <FieldError errors={[errors.url]} />
              </Field>
              <Field orientation="horizontal">
                <Controller
                  control={form.control}
                  name="noOptOutStatement"
                  render={({ field }) => <Checkbox id="k-opt" checked={field.value === true} onCheckedChange={(c) => field.onChange(c === true)} />}
                />
                <FieldLabel htmlFor="k-opt">No statement refuses commercial messages</FieldLabel>
              </Field>
              <Field orientation="horizontal" data-invalid={Boolean(errors.relevantToRole)}>
                <Controller
                  control={form.control}
                  name="relevantToRole"
                  render={({ field }) => <Checkbox id="k-role" checked={field.value === true} onCheckedChange={(c) => field.onChange(c === true)} />}
                />
                <FieldLabel htmlFor="k-role">The message relates to the holder&apos;s business role</FieldLabel>
              </Field>
              <FieldError errors={[errors.relevantToRole]} />
            </>
          ) : null}
          <Field>
            <FieldLabel htmlFor="k-note">Note (optional)</FieldLabel>
            <Textarea id="k-note" rows={2} {...form.register("note")} />
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={form.formState.isSubmitting}>
              Record
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function FetchContactsButton({ businessId }: { businessId: string }) {
  const [pending, start] = useTransition();
  return (
    <Button
      variant="ghost"
      size="sm"
      disabled={pending}
      onClick={() =>
        start(async () => {
          const r = await requestContactFetch({ businessId });
          if (r.ok) toast.success("Fetching published contacts. Fresh data is not fetched again.");
          else toast.error(r.error);
        })
      }
    >
      <DownloadIcon /> {pending ? "Queuing…" : "Fetch published contacts"}
    </Button>
  );
}

export function ContactsPanel({
  businessId,
  contacts,
  canManage,
  canVerify,
  names,
}: {
  businessId: string;
  contacts: Contact[];
  canManage: boolean;
  canVerify: boolean;
  names: Record<string, string>;
}) {
  return (
    <div className="space-y-3">
      {canManage ? (
        <div className="flex flex-wrap gap-2">
          <AddContactDialog businessId={businessId} />
          <FetchContactsButton businessId={businessId} />
        </div>
      ) : null}
      {contacts.length === 0 ? (
        <p className="text-sm text-foreground-light">No contacts recorded.</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Contact</TableHead>
              <TableHead>Source</TableHead>
              <TableHead>Consent</TableHead>
              <TableHead>Marketing eligibility</TableHead>
              {canManage ? <TableHead className="sr-only">Actions</TableHead> : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {contacts.map((c) => {
              const current = c.consents.find((m) => !m.withdrawn_at);
              return (
                <TableRow key={c.id}>
                  <TableCell className="align-top">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs">{c.value}</span>
                      <SyntheticBadge synthetic={c.is_synthetic} />
                      {c.status !== "active" ? <StatusBadge tone="neutral">{humanise(c.status)}</StatusBadge> : null}
                      {c.is_harvested ? <StatusBadge tone="critical">Harvested</StatusBadge> : null}
                    </div>
                    <div className="text-xs text-foreground-lighter">
                      {[c.display_name, c.role_title].filter(Boolean).join(" · ") || humanise(c.kind)}
                    </div>
                  </TableCell>
                  <TableCell className="max-w-56 whitespace-normal align-top text-xs">
                    {humanise(c.source)}
                    {c.source_detail ? <div className="text-foreground-lighter">{c.source_detail}</div> : null}
                    {c.source === "provider" ? (
                      <div className="text-foreground-lighter">Licence: {c.permitted_uses.map(humanise).join(", ") || "none"}</div>
                    ) : null}
                  </TableCell>
                  <TableCell className="max-w-64 whitespace-normal align-top text-xs">
                    {current ? (
                      <>
                        {BASIS_LABEL[current.basis] ?? current.basis}
                        <div className="text-foreground-lighter">
                          Recorded <DateTime value={current.recorded_at} />
                          {current.recorded_by ? ` by ${names[current.recorded_by] ?? "a member"}` : ""}
                        </div>
                        {current.verified_at ? (
                          <div className="text-foreground-lighter">
                            Verified{current.verified_by ? ` by ${names[current.verified_by] ?? "a member"}` : ""}
                          </div>
                        ) : null}
                      </>
                    ) : (
                      <span className="text-foreground-lighter">None recorded</span>
                    )}
                  </TableCell>
                  <TableCell className="max-w-64 whitespace-normal align-top">
                    {c.kind === "email" ? (
                      <>
                        <StatusBadge tone={ELIGIBILITY_TONE[c.eligibility.status]}>{ELIGIBILITY_LABEL[c.eligibility.status]}</StatusBadge>
                        <div className="mt-1 text-xs text-foreground-light">{c.eligibility.reasons[0]}</div>
                      </>
                    ) : (
                      <span className="text-xs text-foreground-lighter">Not used for email</span>
                    )}
                  </TableCell>
                  {canManage ? (
                    <TableCell className="space-y-1 text-right align-top">
                      {c.kind === "email" ? <ConsentDialog contact={c} /> : null}
                      {canVerify && current && !current.verified_at && current.basis.startsWith("inferred") ? (
                        <ReasonDialog
                          trigger={
                            <Button variant="ghost" size="sm">
                              <ShieldCheckIcon /> Verify
                            </Button>
                          }
                          title="Verify inferred consent"
                          description="You must be a different person from the one who recorded it. Check the evidence itself."
                          confirmLabel="Verify"
                          reasonLabel="What you checked"
                          required
                          minLength={10}
                          onConfirm={async (note) => {
                            const r = await verifyMarketingConsent({ consentId: current.id, note });
                            if (r.ok) toast.success("Consent verified.");
                            return r;
                          }}
                        />
                      ) : null}
                      {current ? (
                        <ReasonDialog
                          trigger={
                            <Button variant="ghost" size="sm">
                              Withdraw
                            </Button>
                          }
                          title="Withdraw consent"
                          description="The address stops being eligible at once."
                          confirmLabel="Withdraw"
                          required
                          destructive
                          onConfirm={async (note) => {
                            const r = await withdrawMarketingConsent({ consentId: current.id, note });
                            if (r.ok) toast.success("Consent withdrawn.");
                            return r;
                          }}
                        />
                      ) : null}
                      {!c.is_harvested ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={async () => {
                            const r = await updateBusinessContact({ contactId: c.id, isHarvested: true });
                            if (r.ok) toast.success("Marked as harvested: it can never be emailed.");
                            else toast.error(r.error);
                          }}
                        >
                          Mark harvested
                        </Button>
                      ) : null}
                    </TableCell>
                  ) : null}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
    </div>
  );
}
