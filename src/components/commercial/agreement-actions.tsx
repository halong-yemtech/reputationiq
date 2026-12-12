"use client";

import { ShieldCheckIcon, ShieldXIcon, XCircleIcon } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { ReasonDialog } from "@/components/common/reason-dialog";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { acceptAgreement, terminateAgreement, verifyAgreementAuthority } from "@/server/actions/negotiations";

export function AuthorityActions({ agreementId }: { agreementId: string }) {
  const verify = (decision: "verified" | "rejected") => async (note: string | undefined) => {
    const r = await verifyAgreementAuthority({ agreementId, decision, note });
    if (r.ok) toast.success(decision === "verified" ? "Authority verified. The business is now a client." : "Authority rejected; agreement terminated.");
    return r;
  };
  return (
    <>
      <ReasonDialog
        trigger={
          <Button>
            <ShieldCheckIcon /> Verify authority
          </Button>
        }
        title="Verify authority to act"
        description="Record how you confirmed this person may act for the business (e.g. phoned the listed number and spoke to the owner). Work starts only after this."
        confirmLabel="Verified"
        reasonLabel="How it was checked"
        required
        minLength={10}
        maxLength={1000}
        onConfirm={verify("verified")}
      />
      <ReasonDialog
        trigger={
          <Button variant="outline">
            <ShieldXIcon /> Reject authority
          </Button>
        }
        title="Reject authority"
        description="The agreement is terminated and no work starts."
        confirmLabel="Reject"
        reasonLabel="What was found"
        required
        minLength={10}
        maxLength={1000}
        destructive
        onConfirm={verify("rejected")}
      />
    </>
  );
}

export function TerminateAgreementButton({ agreementId }: { agreementId: string }) {
  return (
    <ReasonDialog
      trigger={
        <Button variant="outline">
          <XCircleIcon /> Terminate
        </Button>
      }
      title="Terminate the agreement"
      description="Any acceptance link stops working. Accepted snapshots are kept unchanged."
      confirmLabel="Terminate"
      required
      minLength={10}
      maxLength={1000}
      destructive
      onConfirm={async (reason) => {
        const r = await terminateAgreement({ agreementId, reason });
        if (r.ok) toast.success("Agreement terminated.");
        return r;
      }}
    />
  );
}

/** Public acceptance: typed name and two explicit confirmations. A reply email is never an acceptance. */
export function AcceptAgreementForm({ token }: { token: string }) {
  const [name, setName] = useState("");
  const [confirmsAuthority, setConfirmsAuthority] = useState(false);
  const [authorisesAction, setAuthorisesAction] = useState(false);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [pending, start] = useTransition();
  if (done) {
    return (
      <p role="status" className="text-sm">
        Thank you. Your acceptance is recorded.{" "}
        {done === "verified"
          ? "We will start work on the listed reviews."
          : "We will contact you to confirm your authority to act for the business before any work starts."}
      </p>
    );
  }
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          setErrors({});
          setError(null);
          const r = await acceptAgreement({ token, name, confirmsAuthority, authorisesAction });
          if (r.ok) setDone(r.data.authority_status);
          else {
            setErrors(r.fieldErrors ?? {});
            setError(r.error);
          }
        });
      }}
    >
      <Field data-invalid={Boolean(errors.name)}>
        <FieldLabel htmlFor="accept-name">Your full name</FieldLabel>
        <Input id="accept-name" autoComplete="name" maxLength={200} value={name} onChange={(e) => setName(e.target.value)} />
        <FieldError>{errors.name?.[0]}</FieldError>
      </Field>
      <Field orientation="horizontal" data-invalid={Boolean(errors.confirmsAuthority)}>
        <Checkbox id="accept-authority" checked={confirmsAuthority} onCheckedChange={(v) => setConfirmsAuthority(v === true)} />
        <FieldLabel htmlFor="accept-authority" className="font-normal">
          I am authorised to act for this business and to accept this agreement on its behalf.
        </FieldLabel>
      </Field>
      <FieldError>{errors.confirmsAuthority?.[0]}</FieldError>
      <Field orientation="horizontal" data-invalid={Boolean(errors.authorisesAction)}>
        <Checkbox id="accept-action" checked={authorisesAction} onCheckedChange={(v) => setAuthorisesAction(v === true)} />
        <FieldLabel htmlFor="accept-action" className="font-normal">
          I authorise you to report the listed reviews to Google through its official channels on the business&apos;s behalf.
        </FieldLabel>
      </Field>
      <FieldError>{errors.authorisesAction?.[0]}</FieldError>
      <FieldDescription>Accepting records your name, the time, your IP address and browser with the agreement text.</FieldDescription>
      {error && Object.keys(errors).length === 0 ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <Button type="submit" disabled={pending}>
        {pending ? "Recording…" : "Accept agreement"}
      </Button>
    </form>
  );
}
