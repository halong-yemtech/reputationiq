"use client";

import { CopyPlusIcon, FilePlusIcon, PencilIcon, PlusIcon, PowerIcon, SaveIcon, TrashIcon, XIcon } from "lucide-react";
import { useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { ReasonDialog } from "@/components/common/reason-dialog";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { formatAud, priceLadder } from "@/lib/commercial/pricing";
import type { PricingVersionRow } from "@/lib/data/queries";
import { INDUSTRY_KEYS } from "@/lib/discovery/reference";
import { centsToAudInput } from "@/lib/money";
import { bpsToPercent, pricingFormSchema, pricingPayload, type PricingFormValues } from "@/lib/validation/schemas";
import { activatePricingVersion, savePricingVersion } from "@/server/actions/commercial";

export function toFormValues(v: PricingVersionRow | null, asNew: boolean): PricingFormValues {
  if (!v) {
    return {
      versionId: null,
      name: "Standard pricing",
      standardPrice: "250",
      minimumPrice: "180",
      maxAutoDiscountPct: "10",
      minMarginPct: "40",
      minimumOrder: "250",
      quoteValidityDays: 14,
      paymentTermsDays: 14,
      gstRegistered: true,
      gstRatePct: "10",
      industryOverrides: [],
      volumeTiers: [
        { minQty: 3, discountPct: "5" },
        { minQty: 5, discountPct: "10" },
      ],
      packages: [],
      notes: "",
    };
  }
  return {
    versionId: asNew ? null : v.id,
    name: asNew ? `${v.name} (copy)`.slice(0, 120) : v.name,
    standardPrice: centsToAudInput(v.standard_unit_price_cents),
    minimumPrice: centsToAudInput(v.minimum_unit_price_cents),
    maxAutoDiscountPct: bpsToPercent(v.max_auto_discount_bps),
    minMarginPct: bpsToPercent(v.min_contribution_margin_bps),
    minimumOrder: centsToAudInput(v.minimum_order_cents),
    quoteValidityDays: v.quote_validity_days,
    paymentTermsDays: v.payment_terms_days,
    gstRegistered: v.gst_registered,
    gstRatePct: bpsToPercent(v.gst_rate_bps),
    industryOverrides: Object.entries(v.industry_overrides).map(([industryKey, cents]) => ({
      industryKey: industryKey as (typeof INDUSTRY_KEYS)[number],
      price: centsToAudInput(cents),
    })),
    volumeTiers: v.volume_tiers.map((t) => ({ minQty: t.min_qty, discountPct: bpsToPercent(t.discount_bps) })),
    packages: v.packages.map((p) => ({ key: p.key, name: p.name, qty: p.qty, price: centsToAudInput(p.price_cents) })),
    notes: v.notes ?? "",
  };
}

const humanIndustry = (k: string) => k.replace(/_/g, " ");
const FIRST_INDUSTRY: (typeof INDUSTRY_KEYS)[number] = INDUSTRY_KEYS[0] ?? "automotive";

export function PricingEditor({ initial, onDone }: { initial: PricingFormValues; onDone?: () => void }) {
  const [v, setV] = useState<PricingFormValues>(initial);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [pending, start] = useTransition();
  const [previewQty, setPreviewQty] = useState("3");
  const set = <K extends keyof PricingFormValues>(k: K, value: PricingFormValues[K]) => setV((s) => ({ ...s, [k]: value }));
  const err = (k: string) => errors[k]?.[0];

  const preview = useMemo(() => {
    const parsed = pricingFormSchema.safeParse(v);
    if (!parsed.success) return null;
    return priceLadder(pricingPayload(parsed.data), Math.max(1, Number.parseInt(previewQty, 10) || 1), null);
  }, [v, previewQty]);

  const save = () =>
    start(async () => {
      setErrors({});
      const r = await savePricingVersion(v);
      if (r.ok) {
        toast.success("Draft saved. Activate it to use it for new quotes.");
        onDone?.();
      } else {
        setErrors(r.fieldErrors ?? { form: [r.error] });
        toast.error(r.error);
      }
    });

  const money = (k: "standardPrice" | "minimumPrice" | "minimumOrder", label: string, hint?: string) => (
    <Field data-invalid={Boolean(err(k))}>
      <FieldLabel htmlFor={`pv-${k}`}>{label}</FieldLabel>
      <Input id={`pv-${k}`} inputMode="decimal" value={v[k]} onChange={(e) => set(k, e.target.value)} />
      {hint ? <FieldDescription>{hint}</FieldDescription> : null}
      <FieldError>{err(k)}</FieldError>
    </Field>
  );
  const pct = (k: "maxAutoDiscountPct" | "minMarginPct" | "gstRatePct", label: string, hint?: string) => (
    <Field data-invalid={Boolean(err(k))}>
      <FieldLabel htmlFor={`pv-${k}`}>{label}</FieldLabel>
      <Input id={`pv-${k}`} inputMode="decimal" value={v[k]} onChange={(e) => set(k, e.target.value)} />
      {hint ? <FieldDescription>{hint}</FieldDescription> : null}
      <FieldError>{err(k)}</FieldError>
    </Field>
  );

  return (
    <div className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Field className="sm:col-span-2 lg:col-span-3" data-invalid={Boolean(err("name"))}>
          <FieldLabel htmlFor="pv-name">Name</FieldLabel>
          <Input id="pv-name" value={v.name} onChange={(e) => set("name", e.target.value)} />
          <FieldError>{err("name")}</FieldError>
        </Field>
        {money("standardPrice", "Standard price per removed review (A$, ex GST)")}
        {money("minimumPrice", "Floor price (A$, ex GST)", "Never shown to the AI. Below it needs a special-price approval.")}
        {money("minimumOrder", "Minimum order (A$, ex GST)")}
        {pct("maxAutoDiscountPct", "Largest automatic discount (%)")}
        {pct("minMarginPct", "Minimum contribution margin (%)", "Planning guard for special prices.")}
        <Field data-invalid={Boolean(err("quoteValidityDays"))}>
          <FieldLabel htmlFor="pv-validity">Quote valid for (days)</FieldLabel>
          <Input id="pv-validity" inputMode="numeric" value={String(v.quoteValidityDays)} onChange={(e) => set("quoteValidityDays", e.target.value)} />
          <FieldError>{err("quoteValidityDays")}</FieldError>
        </Field>
        <Field data-invalid={Boolean(err("paymentTermsDays"))}>
          <FieldLabel htmlFor="pv-terms">Payment terms (days)</FieldLabel>
          <Input id="pv-terms" inputMode="numeric" value={String(v.paymentTermsDays)} onChange={(e) => set("paymentTermsDays", e.target.value)} />
          <FieldError>{err("paymentTermsDays")}</FieldError>
        </Field>
        <Field orientation="horizontal">
          <Switch id="pv-gst" checked={v.gstRegistered} onCheckedChange={(c) => set("gstRegistered", c)} />
          <FieldLabel htmlFor="pv-gst">Registered for GST</FieldLabel>
        </Field>
        {v.gstRegistered ? pct("gstRatePct", "GST rate (%)") : null}
      </div>

      <section className="space-y-2">
        <h3 className="text-sm font-medium">Volume discounts</h3>
        {v.volumeTiers.map((t, i) => (
          <div key={i} className="flex flex-wrap items-end gap-2">
            <Field className="w-36" data-invalid={Boolean(err(`volumeTiers.${i}.minQty`))}>
              <FieldLabel htmlFor={`tier-q-${i}`}>From reviews</FieldLabel>
              <Input
                id={`tier-q-${i}`}
                inputMode="numeric"
                value={String(t.minQty)}
                onChange={(e) => set("volumeTiers", v.volumeTiers.map((x, j) => (j === i ? { ...x, minQty: e.target.value } : x)))}
              />
              <FieldError>{err(`volumeTiers.${i}.minQty`)}</FieldError>
            </Field>
            <Field className="w-36" data-invalid={Boolean(err(`volumeTiers.${i}.discountPct`))}>
              <FieldLabel htmlFor={`tier-d-${i}`}>Discount (%)</FieldLabel>
              <Input
                id={`tier-d-${i}`}
                inputMode="decimal"
                value={t.discountPct}
                onChange={(e) => set("volumeTiers", v.volumeTiers.map((x, j) => (j === i ? { ...x, discountPct: e.target.value } : x)))}
              />
              <FieldError>{err(`volumeTiers.${i}.discountPct`)}</FieldError>
            </Field>
            <Button variant="ghost" size="icon" aria-label="Remove tier" onClick={() => set("volumeTiers", v.volumeTiers.filter((_, j) => j !== i))}>
              <TrashIcon />
            </Button>
          </div>
        ))}
        <Button variant="outline" size="sm" onClick={() => set("volumeTiers", [...v.volumeTiers, { minQty: 10, discountPct: "5" }])}>
          <PlusIcon /> Add tier
        </Button>
      </section>

      <section className="space-y-2">
        <h3 className="text-sm font-medium">Industry prices</h3>
        {v.industryOverrides.map((o, i) => (
          <div key={i} className="flex flex-wrap items-end gap-2">
            <Field className="w-56">
              <FieldLabel>Industry</FieldLabel>
              <Select
                value={o.industryKey}
                onValueChange={(val) =>
                  set("industryOverrides", v.industryOverrides.map((x, j) => (j === i ? { ...x, industryKey: val as typeof o.industryKey } : x)))
                }
              >
                <SelectTrigger aria-label="Industry">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {INDUSTRY_KEYS.map((k) => (
                    <SelectItem key={k} value={k}>
                      {humanIndustry(k)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <FieldError>{err(`industryOverrides.${i}.industryKey`)}</FieldError>
            </Field>
            <Field className="w-40" data-invalid={Boolean(err(`industryOverrides.${i}.price`))}>
              <FieldLabel htmlFor={`ind-p-${i}`}>Price (A$)</FieldLabel>
              <Input
                id={`ind-p-${i}`}
                inputMode="decimal"
                value={o.price}
                onChange={(e) => set("industryOverrides", v.industryOverrides.map((x, j) => (j === i ? { ...x, price: e.target.value } : x)))}
              />
              <FieldError>{err(`industryOverrides.${i}.price`)}</FieldError>
            </Field>
            <Button variant="ghost" size="icon" aria-label="Remove industry price" onClick={() => set("industryOverrides", v.industryOverrides.filter((_, j) => j !== i))}>
              <TrashIcon />
            </Button>
          </div>
        ))}
        <Button
          variant="outline"
          size="sm"
          onClick={() => set("industryOverrides", [...v.industryOverrides, { industryKey: FIRST_INDUSTRY, price: v.standardPrice }])}
        >
          <PlusIcon /> Add industry price
        </Button>
      </section>

      <section className="space-y-2">
        <h3 className="text-sm font-medium">Packages</h3>
        {v.packages.map((p, i) => (
          <div key={i} className="flex flex-wrap items-end gap-2">
            <Field className="w-36" data-invalid={Boolean(err(`packages.${i}.key`))}>
              <FieldLabel htmlFor={`pk-k-${i}`}>Key</FieldLabel>
              <Input id={`pk-k-${i}`} value={p.key} onChange={(e) => set("packages", v.packages.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)))} />
              <FieldError>{err(`packages.${i}.key`)}</FieldError>
            </Field>
            <Field className="w-48" data-invalid={Boolean(err(`packages.${i}.name`))}>
              <FieldLabel htmlFor={`pk-n-${i}`}>Name</FieldLabel>
              <Input id={`pk-n-${i}`} value={p.name} onChange={(e) => set("packages", v.packages.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
              <FieldError>{err(`packages.${i}.name`)}</FieldError>
            </Field>
            <Field className="w-28" data-invalid={Boolean(err(`packages.${i}.qty`))}>
              <FieldLabel htmlFor={`pk-q-${i}`}>Reviews</FieldLabel>
              <Input
                id={`pk-q-${i}`}
                inputMode="numeric"
                value={String(p.qty)}
                onChange={(e) => set("packages", v.packages.map((x, j) => (j === i ? { ...x, qty: e.target.value } : x)))}
              />
              <FieldError>{err(`packages.${i}.qty`)}</FieldError>
            </Field>
            <Field className="w-36" data-invalid={Boolean(err(`packages.${i}.price`))}>
              <FieldLabel htmlFor={`pk-p-${i}`}>Price (A$)</FieldLabel>
              <Input
                id={`pk-p-${i}`}
                inputMode="decimal"
                value={p.price}
                onChange={(e) => set("packages", v.packages.map((x, j) => (j === i ? { ...x, price: e.target.value } : x)))}
              />
              <FieldError>{err(`packages.${i}.price`)}</FieldError>
            </Field>
            <Button variant="ghost" size="icon" aria-label="Remove package" onClick={() => set("packages", v.packages.filter((_, j) => j !== i))}>
              <TrashIcon />
            </Button>
          </div>
        ))}
        <Button variant="outline" size="sm" onClick={() => set("packages", [...v.packages, { key: "bundle_10", name: "Up to 10 reviews", qty: 10, price: "2000" }])}>
          <PlusIcon /> Add package
        </Button>
      </section>

      <Field data-invalid={Boolean(err("notes"))}>
        <FieldLabel htmlFor="pv-notes">Notes</FieldLabel>
        <Textarea id="pv-notes" rows={2} maxLength={1000} value={v.notes ?? ""} onChange={(e) => set("notes", e.target.value)} />
      </Field>

      <section className="space-y-2 rounded-md border p-4">
        <div className="flex flex-wrap items-end gap-3">
          <h3 className="text-sm font-medium">Preview</h3>
          <Field className="w-36">
            <FieldLabel htmlFor="pv-preview">Confirmed reviews</FieldLabel>
            <Input id="pv-preview" inputMode="numeric" value={previewQty} onChange={(e) => setPreviewQty(e.target.value)} />
          </Field>
        </div>
        {preview === null ? (
          <p className="text-sm text-foreground-light">Fix the fields above to see the options.</p>
        ) : preview.length === 0 ? (
          <p className="text-sm text-foreground-light">No options: the order is below the minimum.</p>
        ) : (
          <ul className="space-y-1 text-sm">
            {preview.map((o) => (
              <li key={o.id} className="flex justify-between gap-2">
                <span>
                  {o.label} · {o.quantity} × {formatAud(o.unit_price_cents)}
                  {o.discount_bps > 0 ? ` (${bpsToPercent(o.discount_bps)}% off)` : ""}
                </span>
                <span className="tabular-nums">{formatAud(o.total_cents)} incl. GST</span>
              </li>
            ))}
          </ul>
        )}
        <p className="text-xs text-foreground-lighter">The database computes the prices actually offered, with the same rules.</p>
      </section>

      {errors.form ? <p className="text-sm text-destructive">{errors.form[0]}</p> : null}
      <Button onClick={save} disabled={pending}>
        <SaveIcon /> {pending ? "Saving…" : v.versionId ? "Save draft" : "Create draft"}
      </Button>
    </div>
  );
}

export function ActivatePricingButton({ versionId }: { versionId: string }) {
  return (
    <ReasonDialog
      trigger={
        <Button size="sm">
          <PowerIcon /> Activate
        </Button>
      }
      title="Activate this pricing version"
      description="New quotes use it immediately. Existing quotes and agreements keep the version they were made with. The previous active version is retired."
      confirmLabel="Activate"
      required
      minLength={10}
      onConfirm={async (reason) => {
        const r = await activatePricingVersion({ versionId, reason });
        if (r.ok) toast.success("Pricing version activated.");
        return r;
      }}
    />
  );
}

/** Version list item actions: edit a draft, or start a new draft from any version. */
export function PricingVersionEditor({ version, canManage }: { version: PricingVersionRow | null; canManage: boolean }) {
  const [mode, setMode] = useState<"closed" | "edit" | "copy">(version ? "closed" : "closed");
  if (!canManage) return null;
  if (mode !== "closed") {
    return (
      <div className="space-y-3 border-t pt-4">
        <PricingEditor initial={toFormValues(version, mode === "copy")} onDone={() => setMode("closed")} />
        <Button variant="ghost" onClick={() => setMode("closed")}>
          <XIcon /> Close editor
        </Button>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap gap-2">
      {version?.status === "draft" ? (
        <Button size="sm" variant="outline" onClick={() => setMode("edit")}>
          <PencilIcon /> Edit draft
        </Button>
      ) : null}
      <Button size="sm" variant="outline" onClick={() => setMode("copy")}>
        {version ? <CopyPlusIcon /> : <FilePlusIcon />} {version ? "New draft from this" : "New pricing version"}
      </Button>
    </div>
  );
}
