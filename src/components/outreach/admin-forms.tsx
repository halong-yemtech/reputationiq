"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { ArchiveIcon, BanIcon, CheckIcon, PauseIcon, PencilIcon, PlusIcon, SaveIcon, Trash2Icon } from "lucide-react";
import { useState, useTransition } from "react";
import { Controller, useForm } from "react-hook-form";
import { toast } from "sonner";
import { ReasonDialog } from "@/components/common/reason-dialog";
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
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import type { SendingIdentityRow } from "@/lib/data/queries";
import { microsToAudInput } from "@/lib/money";
import { AU_STATES } from "@/lib/discovery/reference";
import {
  addSuppressionSchema,
  publicHolidaySchema,
  sendingIdentitySchema,
  type PublicHolidayValues,
  type SendingIdentityValues,
} from "@/lib/validation/schemas";
import { addSuppression, removeSuppression, setOutreachPolicy, setWebsiteLookupPolicy } from "@/server/actions/contacts";
import {
  addPublicHoliday,
  removePublicHoliday,
  saveSendingIdentity,
  setIdentityTracking,
  setSendingIdentityStatus,
  setTestInbox,
} from "@/server/actions/email";
import { setGoogleInboundAddress } from "@/server/actions/google-emails";

export function IdentityDialog({ organisationId, identity }: { organisationId: string; identity?: SendingIdentityRow }) {
  const [open, setOpen] = useState(false);
  const form = useForm<SendingIdentityValues>({
    resolver: zodResolver(sendingIdentitySchema),
    defaultValues: identity
      ? {
          organisationId,
          identityId: identity.id,
          label: identity.label,
          fromName: identity.from_name,
          fromAddress: identity.from_address,
          replyDomain: identity.reply_domain,
          providerKey: identity.provider_key as "simulated" | "mailersend" | "resend",
          companyName: identity.company_name,
          companyAbn: identity.company_abn ?? "",
          postalAddress: identity.postal_address,
          dailyLimit: identity.daily_limit,
          perMinuteLimit: identity.per_minute_limit,
          costPerEmail: microsToAudInput(identity.cost_micros_per_email),
        }
      : {
          organisationId,
          label: "Simulated outreach",
          fromName: "",
          fromAddress: "outreach@reputationiq.example",
          replyDomain: "reply.reputationiq.example",
          providerKey: "simulated",
          companyName: "",
          companyAbn: "",
          postalAddress: "",
          dailyLimit: 200,
          perMinuteLimit: 10,
          costPerEmail: "0.001",
        },
  });
  const e = form.formState.errors;
  const submit = form.handleSubmit(async (values) => {
    const r = await saveSendingIdentity(values);
    if (r.ok) {
      toast.success(identity ? "Identity saved." : "Identity created. Approve it before it can send.");
      setOpen(false);
    } else {
      for (const [k, m] of Object.entries(r.fieldErrors ?? {})) form.setError(k as keyof SendingIdentityValues, { message: m[0] });
      if (!r.fieldErrors) form.setError("fromAddress", { message: r.error });
    }
  });
  const text = (name: keyof SendingIdentityValues, label: string, hint?: string) => (
    <Field data-invalid={Boolean(e[name])}>
      <FieldLabel htmlFor={`id-${name}`}>{label}</FieldLabel>
      <Input id={`id-${name}`} {...form.register(name)} />
      {hint ? <FieldDescription>{hint}</FieldDescription> : null}
      <FieldError errors={[e[name]]} />
    </Field>
  );
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {identity ? (
          <Button size="sm" variant="ghost">
            <PencilIcon /> Edit
          </Button>
        ) : (
          <Button>
            <PlusIcon /> New identity
          </Button>
        )}
      </DialogTrigger>
      <DialogContent className="sm:max-w-2xl">
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>{identity ? "Edit sending identity" : "New sending identity"}</DialogTitle>
            <DialogDescription>
              The simulated provider only accepts reserved example domains, so nothing it produces can be mistaken for real mail.
              MailerSend needs the sending domain&apos;s SPF, DKIM and DMARC verified before approval, and sends only while the organisation
              is in live mode; until then its messages go to the simulated provider. Changing the address, domain or provider of an
              approved identity suspends it until it is approved again.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-3 sm:grid-cols-2">
            {text("label", "Label")}
            <Field>
              <FieldLabel htmlFor="id-provider">Provider</FieldLabel>
              <Controller
                control={form.control}
                name="providerKey"
                render={({ field }) => (
                  <Select value={field.value} onValueChange={field.onChange}>
                    <SelectTrigger id="id-provider" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="simulated">Simulated (no email leaves the system)</SelectItem>
                      <SelectItem value="mailersend">MailerSend (sends only in live mode, after DNS checks pass)</SelectItem>
                      {identity?.provider_key === "resend" ? (
                        <SelectItem value="resend">Resend (no adapter; cannot send)</SelectItem>
                      ) : null}
                    </SelectContent>
                  </Select>
                )}
              />
            </Field>
            {text("fromName", "From name")}
            {text("fromAddress", "From address")}
            {text("replyDomain", "Reply domain", "Replies go to reply+<token>@ this domain.")}
            {text("companyName", "Company legal name", "Shown in every commercial email (Spam Act sender identification).")}
            {text("companyAbn", "ABN (optional)")}
            {text("costPerEmail", "Cost per email (AUD)")}
            {text("dailyLimit", "Emails per day")}
            {text("perMinuteLimit", "Emails per minute")}
          </div>
          <Field data-invalid={Boolean(e.postalAddress)}>
            <FieldLabel htmlFor="id-postal">Postal address</FieldLabel>
            <Textarea id="id-postal" rows={2} {...form.register("postalAddress")} />
            <FieldError errors={[e.postalAddress]} />
          </Field>
          <DialogFooter>
            <Button type="submit" disabled={form.formState.isSubmitting}>
              <SaveIcon /> Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function IdentityStatusActions({ identity }: { identity: SendingIdentityRow }) {
  const [pending, start] = useTransition();
  const set = (status: "approved" | "suspended" | "retired", reason?: string) =>
    setSendingIdentityStatus({ identityId: identity.id, status, reason }).then((r) => {
      if (r.ok) toast.success(`Identity ${status}.`);
      return r;
    });
  return (
    <div className="flex justify-end gap-1">
      {identity.status !== "approved" && identity.status !== "retired" ? (
        <Button
          size="sm"
          disabled={pending} loading={pending}
          onClick={() =>
            start(async () => {
              const r = await set("approved");
              if (!r.ok) toast.error(r.error);
            })
          }
        >
          <CheckIcon /> Approve
        </Button>
      ) : null}
      {identity.status === "approved" ? (
        <ReasonDialog
          trigger={
            <Button size="sm" variant="outline">
              <PauseIcon /> Suspend
            </Button>
          }
          title="Suspend this identity"
          description="It stops sending at once and its active campaigns pause. Traffic is never moved to another identity."
          confirmLabel="Suspend"
          required
          onConfirm={(reason) => set("suspended", reason)}
        />
      ) : null}
      {identity.status !== "retired" ? (
        <ReasonDialog
          trigger={
            <Button size="sm" variant="ghost">
              <ArchiveIcon /> Retire
            </Button>
          }
          title="Retire this identity"
          description="It can never send again."
          confirmLabel="Retire"
          required
          destructive
          onConfirm={(reason) => set("retired", reason)}
        />
      ) : null}
    </div>
  );
}

export function OutreachPolicyForm({
  organisationId,
  allow,
  reference,
  isOwner,
}: {
  organisationId: string;
  allow: boolean;
  reference: string | null;
  isOwner: boolean;
}) {
  const [next, setNext] = useState(allow);
  const [ref, setRef] = useState(reference ?? "");
  return (
    <div className="space-y-3">
      <Field orientation="horizontal">
        <Switch id="pol-allow" checked={next} onCheckedChange={setNext} disabled={!isOwner} />
        <FieldLabel htmlFor="pol-allow">Allow inferred consent from conspicuous publication</FieldLabel>
      </Field>
      <Field>
        <FieldLabel htmlFor="pol-ref">Legal review reference</FieldLabel>
        <Input id="pol-ref" value={ref} onChange={(e) => setRef(e.target.value)} disabled={!isOwner} />
        <FieldDescription>
          Required to turn it on. Even then each address needs recorded evidence and a second person&apos;s verification. Public
          availability alone is never consent.
        </FieldDescription>
      </Field>
      {isOwner ? (
        <ReasonDialog
          trigger={
            <Button disabled={next === allow && (ref || null) === reference}>
              <SaveIcon /> Save policy
            </Button>
          }
          title={next ? "Turn on inferred consent from publication" : "Turn off inferred consent from publication"}
          description={next ? "Only with a legal review that approved this policy." : "Addresses relying on it stop being eligible at once."}
          confirmLabel="Save"
          required
          minLength={10}
          onConfirm={(reason) =>
            setOutreachPolicy({ organisationId, allow: next, legalReviewReference: ref || undefined, reason }).then((r) => {
              if (r.ok) toast.success("Policy saved.");
              return r;
            })
          }
        />
      ) : (
        <p className="text-xs text-foreground-lighter">Only an owner can change this policy.</p>
      )}
    </div>
  );
}

/** The owner's switch for website email lookups (off by default; every change is audited). */
export function WebsiteLookupPolicyForm({ organisationId, enabled, isOwner }: { organisationId: string; enabled: boolean; isOwner: boolean }) {
  const [next, setNext] = useState(enabled);
  return (
    <div className="space-y-3">
      <Field orientation="horizontal">
        <Switch id="pol-website" checked={next} onCheckedChange={setNext} disabled={!isOwner} />
        <FieldLabel htmlFor="pol-website">Allow reading business websites for published email addresses</FieldLabel>
      </Field>
      <FieldDescription>
        Reads only the business&apos;s own domain (robots.txt, the home page and up to three contact or about pages) and only when staff ask.
        Found addresses are saved without consent: none can be emailed until consent is recorded. Email, provider calls and payments stay
        in simulation.
      </FieldDescription>
      {isOwner ? (
        <ReasonDialog
          trigger={
            <Button disabled={next === enabled}>
              <SaveIcon /> Save
            </Button>
          }
          title={next ? "Turn on website lookups" : "Turn off website lookups"}
          description={
            next
              ? "The system will read business websites when staff ask. Address-harvesting rules in the Spam Act apply to how found addresses are used."
              : "Queued lookups stop before reading any site."
          }
          confirmLabel="Save"
          required
          minLength={10}
          onConfirm={(reason) =>
            setWebsiteLookupPolicy({ organisationId, enabled: next, reason }).then((r) => {
              if (r.ok) toast.success(next ? "Website lookups are on." : "Website lookups are off.");
              return r;
            })
          }
        />
      ) : (
        <p className="text-xs text-foreground-lighter">Only an owner can change this.</p>
      )}
    </div>
  );
}

export function AddSuppressionForm({ organisationId }: { organisationId: string }) {
  const form = useForm({
    resolver: zodResolver(addSuppressionSchema),
    defaultValues: { organisationId, kind: "address" as const, value: "", reason: "staff" as const, note: "" },
  });
  const submit = form.handleSubmit(async (v) => {
    const r = await addSuppression(v);
    if (r.ok) {
      toast.success("Suppressed. No email will be sent to it.");
      form.reset({ organisationId, kind: v.kind, value: "", reason: v.reason, note: "" });
    } else form.setError("value", { message: r.error });
  });
  return (
    <form onSubmit={submit} className="flex flex-wrap items-end gap-2">
      <Controller
        control={form.control}
        name="kind"
        render={({ field }) => (
          <Select value={field.value} onValueChange={field.onChange}>
            <SelectTrigger className="w-32" aria-label="Kind">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="address">Address</SelectItem>
              <SelectItem value="domain">Domain</SelectItem>
            </SelectContent>
          </Select>
        )}
      />
      <Field data-invalid={Boolean(form.formState.errors.value)} className="min-w-64 flex-1">
        <FieldLabel htmlFor="sup-value" className="sr-only">
          Address or domain
        </FieldLabel>
        <Input id="sup-value" placeholder="name@example.com or example.com" {...form.register("value")} />
        <FieldError errors={[form.formState.errors.value]} />
      </Field>
      <Controller
        control={form.control}
        name="reason"
        render={({ field }) => (
          <Select value={field.value} onValueChange={field.onChange}>
            <SelectTrigger className="w-44" aria-label="Reason">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="staff">Staff decision</SelectItem>
              <SelectItem value="declined">Declined</SelectItem>
              <SelectItem value="legal_request">Legal request</SelectItem>
            </SelectContent>
          </Select>
        )}
      />
      <Button type="submit" disabled={form.formState.isSubmitting}>
        <BanIcon /> Suppress
      </Button>
    </form>
  );
}

export function RemoveSuppressionButton({ suppressionId, needsConsent }: { suppressionId: string; needsConsent: boolean }) {
  const [consentId, setConsentId] = useState("");
  return (
    <ReasonDialog
      trigger={
        <Button size="sm" variant="ghost">
          <Trash2Icon /> Remove
        </Button>
      }
      title="Remove this suppression"
      description={
        needsConsent ? (
          <span className="space-y-2">
            <span className="block">
              The recipient asked not to be contacted. Record new express consent from them on the business page first, then paste its
              record ID here.
            </span>
            <Input aria-label="Consent record ID" className="font-mono" value={consentId} onChange={(e) => setConsentId(e.target.value)} />
          </span>
        ) : (
          "Email may be sent to it again if it is otherwise eligible."
        )
      }
      confirmLabel="Remove"
      required
      minLength={10}
      onConfirm={(reason) =>
        removeSuppression({ suppressionId, reason, consentId: consentId || undefined }).then((r) => {
          if (r.ok) toast.success("Suppression removed.");
          return r;
        })
      }
    />
  );
}

/**
 * Outreach phase 1 (owner decision of 2026-12-16): test campaigns deliver only
 * to this inbox. Real email reaches it only with the switch on, a real sending
 * identity and LIVE_SIDE_EFFECTS_ENABLED on the server; otherwise it is simulated.
 */
export function TestInboxForm({
  organisationId,
  address,
  live,
  isOwner,
}: {
  organisationId: string;
  address: string | null;
  live: boolean;
  isOwner: boolean;
}) {
  const [nextAddress, setNextAddress] = useState(address ?? "");
  const [nextLive, setNextLive] = useState(live);
  const normalised = nextAddress.trim().toLowerCase();
  const changed = normalised !== (address ?? "") || nextLive !== live;
  const invalid = nextLive && normalised === "";
  return (
    <div className="space-y-3">
      <Field className="max-w-md">
        <FieldLabel htmlFor="ti-address">Test inbox</FieldLabel>
        <Input
          id="ti-address"
          type="email"
          autoComplete="email"
          placeholder="you@yourdomain.com"
          value={nextAddress}
          onChange={(e) => setNextAddress(e.target.value)}
          disabled={!isOwner}
        />
        <FieldDescription>
          Every campaign email, follow-up and reply in a test conversation goes here instead of to the business. The business&apos;s address
          stays on the message as the intended recipient.
        </FieldDescription>
      </Field>
      <Field orientation="horizontal">
        <Switch id="ti-live" checked={nextLive} onCheckedChange={setNextLive} disabled={!isOwner} />
        <FieldLabel htmlFor="ti-live">Send real email to the test inbox</FieldLabel>
      </Field>
      <FieldDescription>
        Off: test email is simulated. On: it is sent through the sending identity&apos;s provider, to this address only, once the server has
        LIVE_SIDE_EFFECTS_ENABLED set. Bounces, complaints, unsubscribes and replies on test email never suppress or unsubscribe a real
        business.
      </FieldDescription>
      {invalid ? <p className="text-xs text-destructive">Set the test inbox before sending real test email.</p> : null}
      {isOwner ? (
        <ReasonDialog
          trigger={
            <Button disabled={!changed || invalid}>
              <SaveIcon /> Save
            </Button>
          }
          title={nextLive ? "Send real test email" : "Save the test inbox"}
          description={
            nextLive
              ? `Test campaigns will send real email to ${normalised}. Nothing is sent to any business.`
              : "Test email stays simulated."
          }
          confirmLabel="Save"
          required
          minLength={10}
          maxLength={1000}
          onConfirm={(reason) =>
            setTestInbox({ organisationId, address: normalised, live: nextLive, reason }).then((r) => {
              if (r.ok) toast.success(nextLive ? "Test email goes to the test inbox for real." : "Test inbox saved.");
              return r;
            })
          }
        />
      ) : (
        <p className="text-xs text-foreground-lighter">Only an owner can change this.</p>
      )}
    </div>
  );
}

/** Open and click tracking for one identity: on for the test inbox, off for prospects until the owner decides. */
export function IdentityTrackingForm({ identity, canEdit }: { identity: SendingIdentityRow; canEdit: boolean }) {
  const [opens, setOpens] = useState(identity.track_opens);
  const [clicks, setClicks] = useState(identity.track_clicks);
  const changed = opens !== identity.track_opens || clicks !== identity.track_clicks;
  const editable = canEdit && identity.status !== "retired";
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
      <Field orientation="horizontal" className="w-auto">
        <Switch id={`tr-o-${identity.id}`} checked={opens} onCheckedChange={setOpens} disabled={!editable} />
        <FieldLabel htmlFor={`tr-o-${identity.id}`}>Opens</FieldLabel>
      </Field>
      <Field orientation="horizontal" className="w-auto">
        <Switch id={`tr-c-${identity.id}`} checked={clicks} onCheckedChange={setClicks} disabled={!editable} />
        <FieldLabel htmlFor={`tr-c-${identity.id}`}>Clicks</FieldLabel>
      </Field>
      {editable ? (
        <ReasonDialog
          trigger={
            <Button size="sm" variant="outline" disabled={!changed}>
              <SaveIcon /> Save
            </Button>
          }
          title={`Tracking for ${identity.label}`}
          description="Applies to email sent from now on. Opens are counted from a pixel that many mail apps load automatically, so treat them as a rough signal. Clicks rewrite links through the provider."
          confirmLabel="Save"
          required
          minLength={10}
          onConfirm={(reason) =>
            setIdentityTracking({ identityId: identity.id, trackOpens: opens, trackClicks: clicks, reason: reason ?? "" }).then((r) => {
              if (r.ok) toast.success("Tracking saved.");
              return r;
            })
          }
        />
      ) : null}
    </div>
  );
}

export function AddPublicHolidayForm({ organisationId }: { organisationId: string }) {
  const form = useForm<PublicHolidayValues>({
    resolver: zodResolver(publicHolidaySchema),
    defaultValues: { organisationId, date: "", state: "", name: "" },
  });
  const e = form.formState.errors;
  const submit = form.handleSubmit(async (v) => {
    const r = await addPublicHoliday(v);
    if (r.ok) {
      toast.success("Holiday added. Sending skips it.");
      form.reset({ organisationId, date: "", state: v.state, name: "" });
    } else {
      for (const [k, m] of Object.entries(r.fieldErrors ?? {})) form.setError(k as keyof PublicHolidayValues, { message: m[0] });
      if (!r.fieldErrors) form.setError("date", { message: r.error });
    }
  });
  return (
    <form onSubmit={submit} className="flex flex-wrap items-end gap-2">
      <Field data-invalid={Boolean(e.date)} className="w-40">
        <FieldLabel htmlFor="ph-date">Date</FieldLabel>
        <Input id="ph-date" type="date" {...form.register("date")} />
        <FieldError errors={[e.date]} />
      </Field>
      <Field className="w-40">
        <FieldLabel htmlFor="ph-state">State</FieldLabel>
        <Controller
          control={form.control}
          name="state"
          render={({ field }) => (
            <Select value={field.value || "all"} onValueChange={(v) => field.onChange(v === "all" ? "" : v)}>
              <SelectTrigger id="ph-state" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">Every state</SelectItem>
                {AU_STATES.map((s) => (
                  <SelectItem key={s.code} value={s.code}>
                    {s.code}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        />
      </Field>
      <Field data-invalid={Boolean(e.name)} className="w-56">
        <FieldLabel htmlFor="ph-name">Name</FieldLabel>
        <Input id="ph-name" placeholder="Labour Day" {...form.register("name")} />
        <FieldError errors={[e.name]} />
      </Field>
      <Button type="submit" variant="outline" disabled={form.formState.isSubmitting}>
        <PlusIcon /> Add holiday
      </Button>
    </form>
  );
}

export function RemovePublicHolidayButton({ holidayId }: { holidayId: string }) {
  const [pending, start] = useTransition();
  return (
    <Button
      size="sm"
      variant="ghost"
      disabled={pending} loading={pending}
      onClick={() =>
        start(async () => {
          const r = await removePublicHoliday({ holidayId });
          if (r.ok) toast.success("Holiday removed.");
          else toast.error(r.error);
        })
      }
    >
      <Trash2Icon /> Remove
    </Button>
  );
}

/**
 * The Google inbound address: the MailerSend inbound route's address that the
 * owner's Gmail forwards Google's review-report emails to. Email to it is never
 * a reply. A new address needs Gmail's forwarding confirmation again.
 */
export function GoogleInboundAddressForm({ organisationId, address }: { organisationId: string; address: string | null }) {
  const [next, setNext] = useState(address ?? "");
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const normalised = next.trim().toLowerCase();
  const changed = normalised !== (address ?? "");
  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await setGoogleInboundAddress({ organisationId, address: normalised });
          if (r.ok) {
            setError(undefined);
            toast.success(normalised ? "Google inbound address saved." : "Google inbound address cleared.");
          } else setError(r.fieldErrors?.address?.[0] ?? r.error);
        });
      }}
    >
      <Field data-invalid={Boolean(error)} className="max-w-xl">
        <FieldLabel htmlFor="google-inbound-address">Google inbound address</FieldLabel>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input
            id="google-inbound-address"
            type="email"
            inputMode="email"
            autoComplete="off"
            spellCheck={false}
            placeholder="abc123@inbound.mailersend.net"
            className="font-mono"
            value={next}
            onChange={(e) => setNext(e.target.value)}
            aria-invalid={Boolean(error)}
          />
          <Button type="submit" disabled={!changed} loading={pending} className="shrink-0">
            <SaveIcon /> {pending ? "Saving…" : "Save"}
          </Button>
        </div>
        <FieldDescription>
          The address of the MailerSend inbound route that posts to the CRM. Email to it is only ever read as Google&apos;s, never as a reply.
          Leave empty to stop.
        </FieldDescription>
        <FieldError errors={error ? [{ message: error }] : []} />
      </Field>
    </form>
  );
}
