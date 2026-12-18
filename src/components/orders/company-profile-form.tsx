"use client";

import { EyeIcon, SaveIcon } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { PdfPreviewDialog, usePdfPreview } from "@/components/documents/pdf-preview";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import type { CompanyProfile } from "@/lib/data/orders";
import { companyProfileSchema, fieldErrors } from "@/lib/validation/schemas";
import { setCompanyProfile } from "@/server/actions/orders";

type Key = "brandName" | "legalName" | "abn" | "address" | "email" | "phone" | "website";

const FIELDS: { key: Key; label: string; placeholder: string; type?: string; wide?: boolean; hint?: string }[] = [
  { key: "brandName", label: "Brand", placeholder: "ReputationIQ", hint: "Shown large in the letterhead." },
  { key: "legalName", label: "Legal name", placeholder: "Example Pty Ltd", hint: "The party the business authorises." },
  { key: "abn", label: "ABN", placeholder: "12 345 678 901" },
  { key: "address", label: "Address", placeholder: "Level 1, 1 Example Street, Sydney NSW 2000", wide: true },
  { key: "email", label: "Email", placeholder: "hello@example.com.au", type: "email" },
  { key: "phone", label: "Phone", placeholder: "(02) 5550 0123", type: "tel" },
  { key: "website", label: "Website", placeholder: "example.com.au" },
];

/** Owner only: our company as the letter of authorisation names it. Letters already made keep their details. */
export function CompanyProfileForm({ organisationId, company }: { organisationId: string; company: CompanyProfile }) {
  const p = company.profile;
  const initial: Record<Key, string> = {
    brandName: p.brand_name ?? "",
    legalName: p.legal_name ?? "",
    abn: p.abn ?? "",
    address: p.address ?? "",
    email: p.email ?? "",
    phone: p.phone ?? "",
    website: p.website ?? "",
  };
  const [values, setValues] = useState(initial);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [pending, start] = useTransition();
  const preview = usePdfPreview();
  const changed = (Object.keys(initial) as Key[]).some((k) => values[k].trim() !== initial[k]);
  const fallback: Partial<Record<Key, string>> = {
    brandName: company.fallback.brand_name,
    legalName: company.fallback.legal_name ?? undefined,
    abn: company.fallback.abn ?? undefined,
  };

  return (
    <form
      className="space-y-3"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          const r = await setCompanyProfile({ organisationId, ...values });
          if (r.ok) {
            // Show what was stored (an ABN without its spaces, a normalised email).
            const saved = (r.data ?? {}) as Partial<Record<string, string>>;
            setValues({
              brandName: saved.brand_name ?? "",
              legalName: saved.legal_name ?? "",
              abn: saved.abn ?? "",
              address: saved.address ?? "",
              email: saved.email ?? "",
              phone: saved.phone ?? "",
              website: saved.website ?? "",
            });
            setErrors({});
            toast.success("Company details saved. New letters of authorisation use them.");
          } else {
            setErrors(r.fieldErrors ?? {});
            toast.error(r.error);
          }
        });
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        {FIELDS.map((f) => (
          <Field key={f.key} className={f.wide ? "sm:col-span-2" : undefined}>
            <FieldLabel htmlFor={`company-${f.key}`}>{f.label}</FieldLabel>
            <Input
              id={`company-${f.key}`}
              type={f.type ?? "text"}
              value={values[f.key]}
              placeholder={fallback[f.key] ?? f.placeholder}
              onChange={(e) => setValues((v) => ({ ...v, [f.key]: e.target.value }))}
              disabled={!company.is_owner || pending}
            />
            {fallback[f.key] && !values[f.key].trim() ? (
              <FieldDescription>Empty: {fallback[f.key]}, from the company record.</FieldDescription>
            ) : f.hint ? (
              <FieldDescription>{f.hint}</FieldDescription>
            ) : null}
            <FieldError errors={(errors[f.key] ?? []).map((message) => ({ message }))} />
          </Field>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {company.is_owner ? (
          <Button type="submit" disabled={!changed || pending} loading={pending}>
            <SaveIcon /> Save
          </Button>
        ) : null}
        <Button
          type="button"
          variant="outline"
          disabled={preview.state.status === "loading"}
          onClick={() => {
            // Check the fields first, so a mistake is highlighted here rather than printed.
            const parsed = companyProfileSchema.safeParse({ organisationId, ...values });
            if (!parsed.success) {
              setErrors(fieldErrors(parsed.error));
              toast.error("Check the highlighted fields.");
              return;
            }
            setErrors({});
            void preview.show(() =>
              fetch("/api/documents/authorisation-sample", {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(values),
                cache: "no-store",
              }),
            );
          }}
        >
          <EyeIcon /> Preview sample letter
        </Button>
        {company.is_owner ? null : <p className="text-xs text-foreground-lighter">Only an owner can change this.</p>}
      </div>
      <PdfPreviewDialog
        preview={preview}
        title="Sample letter of authorisation"
        description="Our company details as typed above (not saved yet), with a made-up business, person and reviews."
        fileName="authorisation-sample.pdf"
      />
    </form>
  );
}
