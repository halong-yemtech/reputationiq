"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { DownloadIcon, MailSearchIcon, PlusIcon, ShieldCheckIcon, TriangleAlertIcon } from "lucide-react";
import Link from "next/link";
import { useState, useTransition } from "react";
import { Controller, useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { DateTime } from "@/components/common/date-time";
import { ReasonDialog } from "@/components/common/reason-dialog";
import { StatusBadge, humanise } from "@/components/common/status-badge";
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
import type { ConsentRecord, Contact, EmailLookup } from "@/lib/data/queries";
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
  requestEmailLookup,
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
    defaultValues: {
      contactId: contact.id,
      basis: "express",
      evidenceKind: "form_submission",
      reference: "",
      url: contact.source === "website" && contact.source_detail?.startsWith("http") ? contact.source_detail : "",
      capturedAt: "",
      note: "",
    },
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
      disabled={pending} loading={pending}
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

function FindEmailButton({ businessId, available, reason }: { businessId: string; available: boolean; reason: string | null }) {
  const [pending, start] = useTransition();
  return (
    <Button
      variant="ghost"
      size="sm"
      disabled={pending || !available} loading={pending}
      title={reason ?? undefined}
      onClick={() =>
        start(async () => {
          const r = await requestEmailLookup({ businessId });
          if (r.ok) toast.success("Looking for email addresses on the business's website. Found addresses still need consent before any email.");
          else toast.error(r.error);
        })
      }
    >
      <MailSearchIcon /> {pending ? "Queuing…" : "Find email on website"}
    </Button>
  );
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en-AU")} ${n === 1 ? one : many}`;

const NOTICE_SENTENCE = "A page says the business does not want unsolicited commercial email.";

/** One line on the latest website email lookup. */
function LookupStatus({ lookup }: { lookup: EmailLookup }) {
  const site = lookup.domain ?? "the website";
  const pages = plural(lookup.pages_checked, "page");
  const text: Record<EmailLookup["status"], string> = {
    requested: `Looking for email addresses on ${site}…`,
    found: `Found ${plural(lookup.emails_found, "address", "addresses")} on ${pages} of ${site} (${lookup.emails_added.toLocaleString("en-AU")} new).`,
    none_found: `No published email address on ${pages} of ${site}.`,
    robots_blocked: `${site} does not allow automated reading (robots.txt), so it was not read.`,
    unreachable: `${site} could not be reached.`,
    redirected_elsewhere: `${site} sends visitors to another domain, so it was not read.`,
    not_own_site: `${site} is not the business's own site, so it was not read.`,
    no_website: "No website on record.",
    lookups_off: "Not read: website lookups were turned off.",
  };
  const when = lookup.status === "requested" ? lookup.requested_at : (lookup.checked_at ?? lookup.requested_at);
  // The notice has its own line below; the rest of the detail (why a site was not read, skipped addresses) is shown as is.
  const detail = lookup.detail?.replace(NOTICE_SENTENCE, "").trim() || null;
  return (
    <div role="status" className="space-y-1 rounded-md border bg-surface-100 px-3 py-2 text-xs text-foreground-light">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <MailSearchIcon className="size-3.5 shrink-0 text-foreground-lighter" aria-hidden />
        <span>{text[lookup.status]}</span>
        {lookup.is_simulated ? <span className="text-foreground-lighter">Simulated for a test business; no request was made.</span> : null}
        <span className="text-foreground-lighter">
          <DateTime value={when} />
        </span>
      </div>
      {detail ? <div className="text-foreground-lighter">{detail}</div> : null}
      {lookup.no_marketing_notice ? (
        <div className="flex items-center gap-1.5 text-warning">
          <TriangleAlertIcon className="size-3.5 shrink-0" aria-hidden />
          The site says it does not want unsolicited commercial email, so consent cannot be inferred from publication.
        </div>
      ) : null}
    </div>
  );
}

function eligibilityText(key: string): string {
  return key === "not_email" ? "Not used for email" : (ELIGIBILITY_LABEL[key as keyof typeof ELIGIBILITY_LABEL] ?? humanise(key));
}

/** Consent and harvesting controls for one contact (contacts.manage; verifying also needs compliance.manage). */
function ContactActions({ contact: c, current, canVerify }: { contact: Contact; current: ConsentRecord | undefined; canVerify: boolean }) {
  return (
    <div className="space-y-1 text-right">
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
    </div>
  );
}

export function ContactsPanel({
  businessId,
  contacts,
  canManage,
  canVerify,
  names,
  website = null,
  emailLookup = null,
  lookupsEnabled = false,
  isSynthetic = false,
}: {
  businessId: string;
  contacts: Contact[];
  canManage: boolean;
  canVerify: boolean;
  names: Record<string, string>;
  /** The business's website domain; a lookup needs one. */
  website?: string | null;
  emailLookup?: EmailLookup | null;
  /** Whether an owner has turned website lookups on (test businesses are always simulated). */
  lookupsEnabled?: boolean;
  isSynthetic?: boolean;
}) {
  const currentConsent = (c: Contact) => c.consents.find((m) => !m.withdrawn_at);
  const eligibilityKey = (c: Contact) => (c.kind === "email" ? c.eligibility.status : "not_email");
  const kinds = [...new Set(contacts.map((c) => c.kind))].sort();
  const sources = [...new Set(contacts.map((c) => c.source))].sort();
  const bases = [...new Set(contacts.map((c) => currentConsent(c)?.basis ?? "none"))].sort();
  const eligibilities = [...new Set(contacts.map(eligibilityKey))].sort();

  const rows: DataRow[] = contacts.map((c) => {
    const current = currentConsent(c);
    const basis = current?.basis ?? "none";
    return {
      id: c.id,
      search: `${c.value} ${c.display_name ?? ""} ${c.role_title ?? ""} ${humanise(c.source)} ${c.source_detail ?? ""} ${BASIS_LABEL[basis] ?? basis} ${eligibilityText(eligibilityKey(c))}`,
      facets: { kind: c.kind, source: c.source, consent: basis, eligibility: eligibilityKey(c) },
      sort: {
        contact: c.value,
        kind: c.kind,
        source: humanise(c.source),
        consent: current ? (BASIS_LABEL[current.basis] ?? current.basis) : null,
        recorded: current?.recorded_at ?? null,
        eligibility: eligibilityText(eligibilityKey(c)),
        added: c.created_at,
      },
      export: { kind: humanise(c.kind), consent: current ? (BASIS_LABEL[current.basis] ?? current.basis) : "None recorded" },
      cells: {
        contact: (
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-xs">{c.value}</span>
              {c.status !== "active" ? <StatusBadge tone="neutral">{humanise(c.status)}</StatusBadge> : null}
              {c.is_harvested ? <StatusBadge tone="critical">Harvested</StatusBadge> : null}
              {c.no_marketing_notice ? <StatusBadge tone="warning">Site says no unsolicited email</StatusBadge> : null}
            </div>
            <div className="text-xs text-foreground-lighter">{[c.display_name, c.role_title].filter(Boolean).join(" · ") || humanise(c.kind)}</div>
          </div>
        ),
        kind: <span className="text-xs">{humanise(c.kind)}</span>,
        source: (
          <div className="max-w-56 text-xs whitespace-normal">
            {humanise(c.source)}
            {c.source === "website" && c.source_detail?.startsWith("http") ? (
              <a href={c.source_detail} target="_blank" rel="noopener noreferrer" className="block break-all text-brand-link">
                {c.source_detail}
              </a>
            ) : c.source_detail ? (
              <div className="text-foreground-lighter">{c.source_detail}</div>
            ) : null}
            {c.source === "provider" ? (
              <div className="text-foreground-lighter">Licence: {c.permitted_uses.map(humanise).join(", ") || "none"}</div>
            ) : null}
          </div>
        ),
        consent: (
          <div className="max-w-64 text-xs whitespace-normal">
            {current ? (
              <>
                {BASIS_LABEL[current.basis] ?? current.basis}
                <div className="text-foreground-lighter">
                  Recorded <DateTime value={current.recorded_at} />
                  {current.recorded_by ? ` by ${names[current.recorded_by] ?? "a member"}` : ""}
                </div>
                {current.verified_at ? (
                  <div className="text-foreground-lighter">Verified{current.verified_by ? ` by ${names[current.verified_by] ?? "a member"}` : ""}</div>
                ) : null}
              </>
            ) : (
              <span className="text-foreground-lighter">None recorded</span>
            )}
          </div>
        ),
        recorded: current ? <DateTime value={current.recorded_at} /> : "—",
        eligibility: (
          <div className="max-w-64 whitespace-normal">
            {c.kind === "email" ? (
              <>
                <StatusBadge tone={ELIGIBILITY_TONE[c.eligibility.status]}>{ELIGIBILITY_LABEL[c.eligibility.status]}</StatusBadge>
                <div className="mt-1 text-xs text-foreground-light">{c.eligibility.reasons[0]}</div>
              </>
            ) : (
              <span className="text-xs text-foreground-lighter">Not used for email</span>
            )}
          </div>
        ),
        added: <DateTime value={c.created_at} />,
        actions: <ContactActions contact={c} current={current} canVerify={canVerify} />,
      },
    };
  });

  return (
    <div className="space-y-3">
      {canManage ? (
        <div className="flex flex-wrap gap-2">
          <AddContactDialog businessId={businessId} />
          <FetchContactsButton businessId={businessId} />
          <FindEmailButton
            businessId={businessId}
            available={Boolean(website) && (lookupsEnabled || isSynthetic)}
            reason={
              !website
                ? "This business has no website on record."
                : !lookupsEnabled && !isSynthetic
                  ? "Website lookups are off. An owner can turn them on under Settings › Email › Compliance."
                  : null
            }
          />
        </div>
      ) : null}
      {canManage && website && !lookupsEnabled && !isSynthetic ? (
        <p className="text-xs text-foreground-lighter">
          Finding emails on the business&apos;s website is off. An owner can turn website lookups on under{" "}
          <Link href="/admin/compliance" className="text-brand-link">
            Settings › Email › Compliance
          </Link>
          .
        </p>
      ) : null}
      {emailLookup ? <LookupStatus lookup={emailLookup} /> : null}
      <DataTable
        noun="contacts"
        searchPlaceholder="Address, name, role or source"
        columns={[
          { key: "contact", header: "Contact", sortable: true },
          { key: "kind", header: "Kind", hidden: true },
          { key: "source", header: "Source", sortable: true },
          { key: "consent", header: "Consent", sortable: true },
          { key: "recorded", header: "Consent recorded", format: "date", hidden: true },
          { key: "eligibility", header: "Marketing eligibility", sortable: true },
          { key: "added", header: "Added", format: "date", hidden: true },
          ...(canManage ? [{ key: "actions", header: "Actions", align: "right" as const, srOnlyHeader: true }] : []),
        ]}
        facets={[
          ...(kinds.length > 1 ? [{ key: "kind", label: "Kind", allLabel: "Email and phone", options: kinds.map((k) => ({ value: k, label: humanise(k) })) }] : []),
          ...(sources.length > 1 ? [{ key: "source", label: "Source", allLabel: "Any source", options: sources.map((v) => ({ value: v, label: humanise(v) })) }] : []),
          ...(bases.length > 1
            ? [{ key: "consent", label: "Consent", allLabel: "Any consent", options: bases.map((v) => ({ value: v, label: BASIS_LABEL[v] ?? humanise(v) })) }]
            : []),
          ...(eligibilities.length > 1
            ? [
                {
                  key: "eligibility",
                  label: "Marketing eligibility",
                  allLabel: "Any eligibility",
                  options: eligibilities.map((v) => ({ value: v, label: eligibilityText(v) })),
                },
              ]
            : []),
        ]}
        rows={rows}
        pageSize={10}
        empty={<p className="px-4 py-10 text-center text-sm text-foreground-light">No contacts recorded.</p>}
      />
    </div>
  );
}
