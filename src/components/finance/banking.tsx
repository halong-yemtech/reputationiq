"use client";

import { CheckIcon, SendIcon, ShieldCheckIcon, SmartphoneIcon, Undo2Icon, XIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { ReasonDialog } from "@/components/common/reason-dialog";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { createClient } from "@/lib/supabase/client";
import { decideBankingDetails, proposeBankingDetails } from "@/server/actions/finance";

/*
 * Bank details (FINANCIAL_LOGIC.md §2). A change is proposed by one person and
 * approved by another, both in a session verified with a second factor; the
 * database checks the session's assurance level (aal2) from the JWT.
 */

export function MfaPanel({ sessionAal }: { sessionAal: string }) {
  const router = useRouter();
  const [factorId, setFactorId] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [enrolment, setEnrolment] = useState<{ id: string; qr: string; secret: string } | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    let active = true;
    void createClient()
      .auth.mfa.listFactors()
      .then(({ data }) => {
        if (!active) return;
        setFactorId(data?.totp[0]?.id ?? null);
        setLoaded(true);
      });
    return () => {
      active = false;
    };
  }, []);

  if (sessionAal === "aal2") {
    return (
      <p className="flex items-center gap-2 text-sm">
        <ShieldCheckIcon className="size-4 text-success" aria-hidden /> This session is verified with a second factor.
      </p>
    );
  }
  if (!loaded) return <p className="text-sm text-foreground-light">Checking your second factor…</p>;

  const enrol = () =>
    start(async () => {
      setError(null);
      const { data, error: e } = await createClient().auth.mfa.enroll({ factorType: "totp", friendlyName: `Authenticator ${Date.now()}` });
      if (e || !data) {
        setError(e?.message ?? "Could not start enrolment. Check that MFA is enabled for this project.");
        return;
      }
      setEnrolment({ id: data.id, qr: data.totp.qr_code, secret: data.totp.secret });
    });

  const verify = (id: string) =>
    start(async () => {
      setError(null);
      const { error: e } = await createClient().auth.mfa.challengeAndVerify({ factorId: id, code: code.trim() });
      if (e) {
        setError("That code did not verify. Check the time on your device and try the current code.");
        return;
      }
      toast.success("Second factor verified for this session.");
      setCode("");
      setEnrolment(null);
      router.refresh();
    });

  const id = enrolment?.id ?? factorId;
  return (
    <div className="space-y-3">
      <p className="text-sm text-foreground-light">
        Proposing or approving bank details needs a session verified with an authenticator app. Codes are checked by Supabase Auth; this
        app never sees your secret after enrolment.
      </p>
      {!id ? (
        <Button type="button" variant="outline" disabled={pending} loading={pending} onClick={enrol}>
          <SmartphoneIcon /> {pending ? "Starting…" : "Set up an authenticator app"}
        </Button>
      ) : null}
      {enrolment ? (
        <div className="space-y-2">
          <p className="text-sm">Scan this code with your authenticator app, or enter the secret by hand.</p>
          {/* eslint-disable-next-line @next/next/no-img-element -- an inline SVG data URL from Supabase Auth */}
          <img src={`data:image/svg+xml;utf-8,${encodeURIComponent(enrolment.qr)}`} alt="Authenticator QR code" className="size-40 bg-white p-2" />
          <p className="font-mono text-xs break-all text-foreground-light">{enrolment.secret}</p>
        </div>
      ) : null}
      {id ? (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            verify(id);
          }}
        >
          <Field className="w-40">
            <FieldLabel htmlFor="mfa-code">Six-digit code</FieldLabel>
            <Input
              id="mfa-code"
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="[0-9]{6}"
              maxLength={6}
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
            />
          </Field>
          <Button type="submit" disabled={pending || code.length !== 6} loading={pending}>
            <ShieldCheckIcon /> {pending ? "Verifying…" : "Verify"}
          </Button>
        </form>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

interface BankingDefaults {
  bankName: string;
  accountName: string;
  businessName: string;
  abn: string;
  businessAddress: string;
  paymentInstructions: string;
  paymentTermsDays: number;
}

export function BankingProposalForm({ defaults, disabled }: { defaults: BankingDefaults; disabled: boolean }) {
  const [values, setValues] = useState({
    ...defaults,
    paymentTermsDays: String(defaults.paymentTermsDays),
    bsb: "",
    accountNumber: "",
    reason: "",
  });
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const set = (key: keyof typeof values) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setValues((v) => ({ ...v, [key]: e.target.value }));

  const field = (key: keyof typeof values, label: string, options: { hint?: string; inputMode?: "numeric"; maxLength?: number } = {}) => (
    <Field data-invalid={Boolean(errors[key])}>
      <FieldLabel htmlFor={`bank-${key}`}>{label}</FieldLabel>
      <Input
        id={`bank-${key}`}
        value={values[key]}
        onChange={set(key)}
        inputMode={options.inputMode}
        maxLength={options.maxLength ?? 200}
        autoComplete="off"
        disabled={disabled}
      />
      {options.hint ? <FieldDescription>{options.hint}</FieldDescription> : null}
      <FieldError>{errors[key]?.[0]}</FieldError>
    </Field>
  );

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          setErrors({});
          setError(null);
          const r = await proposeBankingDetails(values);
          if (r.ok) {
            toast.success("Change proposed. Another administrator must approve it.");
            setValues((v) => ({ ...v, bsb: "", accountNumber: "", reason: "" }));
          } else {
            setErrors(r.fieldErrors ?? {});
            setError(r.error);
          }
        });
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        {field("bankName", "Bank")}
        {field("accountName", "Account name")}
        {field("bsb", "BSB", { inputMode: "numeric", maxLength: 7, hint: "Six digits, e.g. 062-000." })}
        {field("accountNumber", "Account number", { inputMode: "numeric", maxLength: 12 })}
        {field("businessName", "Business name on invoices")}
        {field("abn", "ABN", { inputMode: "numeric", maxLength: 14 })}
        {field("businessAddress", "Business address (optional)", { maxLength: 400 })}
        {field("paymentTermsDays", "Payment terms (days)", { inputMode: "numeric", maxLength: 2 })}
      </div>
      <Field data-invalid={Boolean(errors.paymentInstructions)}>
        <FieldLabel htmlFor="bank-instructions">Payment instructions (optional)</FieldLabel>
        <Textarea id="bank-instructions" rows={2} maxLength={1000} value={values.paymentInstructions} onChange={set("paymentInstructions")} disabled={disabled} />
        <FieldDescription>Printed on invoices under the bank details. Never ask for payment anywhere else.</FieldDescription>
        <FieldError>{errors.paymentInstructions?.[0]}</FieldError>
      </Field>
      <Field data-invalid={Boolean(errors.reason)}>
        <FieldLabel htmlFor="bank-reason">Reason for the change</FieldLabel>
        <Textarea id="bank-reason" rows={2} maxLength={1000} value={values.reason} onChange={set("reason")} disabled={disabled} />
        <FieldDescription>Recorded in the audit log. Never change bank details because an email asked you to.</FieldDescription>
        <FieldError>{errors.reason?.[0]}</FieldError>
      </Field>
      {error && Object.keys(errors).length === 0 ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <Button type="submit" disabled={pending || disabled} loading={pending}>
        <SendIcon /> {pending ? "Proposing…" : "Propose change"}
      </Button>
    </form>
  );
}

export function BankingDecisionButtons({ id, canApprove, canCancel }: { id: string; canApprove: boolean; canCancel: boolean }) {
  const decide = (decision: "approve" | "reject" | "cancel", success: string) => async (note: string | undefined) => {
    const r = await decideBankingDetails({ id, decision, note });
    if (r.ok) toast.success(success);
    return r;
  };
  return (
    <div className="flex flex-wrap gap-2">
      {canApprove ? (
        <>
          <ReasonDialog
            trigger={
              <Button size="sm">
                <CheckIcon /> Approve
              </Button>
            }
            title="Approve these bank details"
            description="Check every digit against a source you trust (not an email). Once active, new invoices carry these details."
            confirmLabel="Approve"
            reasonLabel="Note"
            required={false}
            minLength={0}
            onConfirm={decide("approve", "Bank details approved.")}
          />
          <ReasonDialog
            trigger={
              <Button size="sm" variant="outline">
                <XIcon /> Reject
              </Button>
            }
            title="Reject this change"
            description="The current details stay active."
            confirmLabel="Reject"
            required
            minLength={5}
            destructive
            onConfirm={decide("reject", "Change rejected.")}
          />
        </>
      ) : null}
      {canCancel ? (
        <ReasonDialog
          trigger={
            <Button size="sm" variant="outline">
              <Undo2Icon /> Cancel
            </Button>
          }
          title="Cancel this change"
          description="The proposal is withdrawn and the current details stay active."
          confirmLabel="Cancel change"
          required
          minLength={5}
          destructive
          onConfirm={decide("cancel", "Change cancelled.")}
        />
      ) : null}
    </div>
  );
}
