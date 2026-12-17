"use client";

import { PowerIcon, SaveIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { ReasonDialog } from "@/components/common/reason-dialog";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { INDUSTRIES } from "@/lib/discovery/reference";
import { SCORE_COMPONENT_LABELS, SCORE_COMPONENTS, scoringConfigSchema, type ScoringConfig } from "@/lib/intelligence/scoring";
import { PROBABILITY_STAGES } from "@/lib/intelligence/stages";
import { audToCents, audToMicros, centsToAudInput, microsToAudInput } from "@/lib/money";
import { DECISION_MAX, DECISION_MIN } from "@/lib/validation/schemas";
import { activateScoringModel, saveScoringModel } from "@/server/actions/opportunities";

/** How a form value maps to the stored config: plain numbers, or dollars stored as cents or micros. */
type Unit = "number" | "aud_micros" | "aud_cents";
interface FieldSpec {
  path: string;
  label: string;
  unit: Unit;
  hint?: string;
}

const ECONOMICS: FieldSpec[] = [
  { path: "economics.price_per_case_cents", label: "Planning price per successful case (AUD, ex GST)", unit: "aud_cents", hint: "An assumption for ranking only. Never a quoted price or term." },
  { path: "economics.expected_messages", label: "Expected outreach emails per business", unit: "number" },
  { path: "economics.email_cost_micros", label: "Cost per email (AUD)", unit: "aud_micros" },
  { path: "economics.contact_lookup_cost_micros", label: "Contact lookup cost per business (AUD)", unit: "aud_micros" },
  { path: "economics.ai_negotiation_cost_micros", label: "AI negotiation cost per conversation (AUD)", unit: "aud_micros" },
  { path: "economics.support_minutes", label: "Staff minutes per conversation", unit: "number" },
  { path: "economics.labour_rate_micros_per_hour", label: "Labour rate per hour (AUD)", unit: "aud_micros" },
  { path: "economics.assessment_minutes_per_case", label: "Assessment minutes per case", unit: "number" },
  { path: "economics.reporting_minutes_per_case", label: "Reporting minutes per case", unit: "number" },
  { path: "economics.checks_per_case", label: "Monitoring checks per case", unit: "number" },
  { path: "economics.check_cost_micros", label: "Cost per monitoring check (AUD)", unit: "aud_micros" },
  { path: "economics.payment_processing_micros", label: "Payment processing per invoice (AUD)", unit: "aud_micros" },
  { path: "economics.reminders_per_invoice", label: "Reminders per invoice", unit: "number" },
];

const REFERENCES: FieldSpec[] = [
  { path: "references.size_reviews", label: "Listed reviews for a full size score", unit: "number" },
  { path: "references.full_cases", label: "Expected cases for a full cases score", unit: "number" },
  { path: "references.full_revenue_micros", label: "Expected revenue for a full score (AUD)", unit: "aud_micros" },
  { path: "references.full_contribution_micros", label: "Expected contribution for a full score (AUD)", unit: "aud_micros" },
  { path: "references.zero_acquisition_micros", label: "Acquisition cost that scores zero (AUD)", unit: "aud_micros" },
  { path: "references.zero_operational_micros", label: "Operational cost that scores zero (AUD)", unit: "aud_micros" },
];

const WEIGHTS: FieldSpec[] = SCORE_COMPONENTS.map((c) => ({ path: `weights.${c}`, label: SCORE_COMPONENT_LABELS[c], unit: "number" }));

const PRIORS: FieldSpec[] = PROBABILITY_STAGES.flatMap((s) => [
  { path: `priors.${s.key}.alpha`, label: `${s.label}: α (prior successes)`, unit: "number" as const },
  { path: `priors.${s.key}.beta`, label: `${s.label}: β (prior failures)`, unit: "number" as const },
]);

const OTHER: FieldSpec[] = [
  { path: "industry_suitability.default", label: "Default industry suitability (0–100)", unit: "number" },
  { path: "shrinkage_strength", label: "Shrinkage strength (pseudo-observations)", unit: "number", hint: "How strongly small segments are pulled towards the overall rate." },
];

const ALL_FIELDS = [...WEIGHTS, ...ECONOMICS, ...REFERENCES, ...PRIORS, ...OTHER];

function getPath(obj: unknown, path: string): unknown {
  return path.split(".").reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined), obj);
}

function setPath(obj: Record<string, unknown>, path: string, value: unknown) {
  const keys = path.split(".");
  let o = obj;
  for (const k of keys.slice(0, -1)) {
    o[k] = (o[k] as Record<string, unknown> | undefined) ?? {};
    o = o[k] as Record<string, unknown>;
  }
  o[keys.at(-1)!] = value;
}

function toInput(value: unknown, unit: Unit): string {
  if (typeof value !== "number") return "";
  if (unit === "aud_micros") return microsToAudInput(value);
  if (unit === "aud_cents") return centsToAudInput(value);
  return String(value);
}

/** Form strings -> config. Unparseable money becomes NaN so the schema reports it on the right field. */
function fromInput(value: string, unit: Unit): number {
  const v = value.trim();
  if (v === "") return Number.NaN;
  if (unit === "aud_micros") return audToMicros(v) ?? Number.NaN;
  if (unit === "aud_cents") return audToCents(v) ?? Number.NaN;
  return Number(v);
}

export interface ScoringModelDraft {
  modelId?: string;
  name: string;
  description: string | null;
  config: ScoringConfig;
}

/** Creates a draft version (or edits an existing draft). Activation is a separate, audited step. */
export function ScoringModelForm({ organisationId, initial }: { organisationId: string; initial: ScoringModelDraft }) {
  const router = useRouter();
  const [name, setName] = useState(initial.name);
  const [description, setDescription] = useState(initial.description ?? "");
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries(ALL_FIELDS.map((f) => [f.path, toInput(getPath(initial.config, f.path), f.unit)])),
  );
  const [byIndustry, setByIndustry] = useState<Record<string, string>>(() =>
    Object.fromEntries(
      INDUSTRIES.map((i) => [i.key, toInput(initial.config.industry_suitability.by_industry[i.key], "number")]),
    ),
  );
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [pending, startTransition] = useTransition();

  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const config: Record<string, unknown> = {};
    for (const f of ALL_FIELDS) setPath(config, f.path, fromInput(values[f.path] ?? "", f.unit));
    setPath(
      config,
      "industry_suitability.by_industry",
      Object.fromEntries(
        Object.entries(byIndustry)
          .filter(([, v]) => v.trim() !== "")
          .map(([k, v]) => [k, Number(v)]),
      ),
    );
    const parsed = scoringConfigSchema.safeParse(config);
    const next: Record<string, string> = {};
    if (name.trim().length < 3) next.name = "At least 3 characters.";
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        const key = issue.path.map(String).join(".");
        next[key] ??= Number.isNaN(getPath(config, key)) ? "Enter a valid number." : issue.message;
      }
    }
    setErrors(next);
    if (Object.keys(next).length > 0 || !parsed.success) {
      toast.error("Check the highlighted fields.");
      return;
    }
    startTransition(async () => {
      const result = await saveScoringModel({
        organisationId,
        modelId: initial.modelId,
        name: name.trim(),
        description: description.trim() || undefined,
        config: parsed.data,
      });
      if (result.ok) {
        toast.success(initial.modelId ? "Draft saved." : "Draft version created. Activate it when it is ready.");
        router.push("/opportunities/scoring");
      } else {
        setErrors(Object.fromEntries(Object.entries(result.fieldErrors ?? {}).map(([k, v]) => [k.replace(/^config\./, ""), v[0] ?? ""])));
        toast.error(result.error);
      }
    });
  };

  const input = (f: FieldSpec) => (
    <Field key={f.path} data-invalid={Boolean(errors[f.path])}>
      <FieldLabel htmlFor={f.path}>{f.label}</FieldLabel>
      <Input
        id={f.path}
        inputMode="decimal"
        value={values[f.path] ?? ""}
        aria-invalid={Boolean(errors[f.path])}
        onChange={(e) => setValues((v) => ({ ...v, [f.path]: e.target.value }))}
      />
      {f.hint ? <FieldDescription>{f.hint}</FieldDescription> : null}
      <FieldError>{errors[f.path]}</FieldError>
    </Field>
  );

  const section = (title: string, description: string, fields: FieldSpec[]) => (
    <fieldset className="space-y-3">
      <legend className="text-sm font-medium">{title}</legend>
      <p className="text-xs text-foreground-light">{description}</p>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{fields.map(input)}</div>
    </fieldset>
  );

  return (
    <form onSubmit={submit} className="space-y-8">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field data-invalid={Boolean(errors.name)}>
          <FieldLabel htmlFor="model-name">Name</FieldLabel>
          <Input id="model-name" maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
          <FieldError>{errors.name}</FieldError>
        </Field>
        <Field>
          <FieldLabel htmlFor="model-description">Description (optional)</FieldLabel>
          <Textarea id="model-description" rows={1} maxLength={1000} value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
      </div>
      {section("Weights", "Relative importance of each component (whole numbers 0–100). The score is their weighted mean.", WEIGHTS)}
      {errors.weights ? <p className="text-sm text-destructive">{errors.weights}</p> : null}
      {section("Planning economics", "Used for expected value. Customer money is stored in cents and operating costs in micro-dollars.", ECONOMICS)}
      {section("Score references", "Where each value-based component reaches 100 (or falls to 0).", REFERENCES)}
      {section("Priors", "Beta(α, β) priors per stage, used until outcome data accumulates. Keep them weak: α + β is how many observations the assumption is worth.", PRIORS)}
      {section("Other", "Industry default and segment smoothing.", OTHER)}
      <fieldset className="space-y-3">
        <legend className="text-sm font-medium">Industry suitability overrides</legend>
        <p className="text-xs text-foreground-light">Leave blank to use the default.</p>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {INDUSTRIES.map((i) => {
            const key = `industry_suitability.by_industry.${i.key}`;
            return (
              <Field key={i.key} data-invalid={Boolean(errors[key])}>
                <FieldLabel htmlFor={key}>{i.name}</FieldLabel>
                <Input
                  id={key}
                  inputMode="numeric"
                  value={byIndustry[i.key] ?? ""}
                  onChange={(e) => setByIndustry((v) => ({ ...v, [i.key]: e.target.value }))}
                />
                <FieldError>{errors[key]}</FieldError>
              </Field>
            );
          })}
        </div>
      </fieldset>
      <div className="flex gap-2">
        <Button type="submit" disabled={pending} loading={pending}>
          <SaveIcon /> {pending ? "Saving…" : initial.modelId ? "Save draft" : "Create draft version"}
        </Button>
        <Button type="button" variant="ghost" onClick={() => router.push("/opportunities/scoring")}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** Activating a draft retires the active version, recomputes estimates and rescoring follows. */
export function ActivateModelButton({ modelId, version }: { modelId: string; version: number }) {
  return (
    <ReasonDialog
      trigger={
        <Button size="sm" variant="outline">
          <PowerIcon /> Activate
        </Button>
      }
      title={`Activate version ${version}`}
      description="The current active version is retired and kept for history. Estimates are recomputed with this version's priors and every open opportunity is rescored."
      confirmLabel="Activate"
      reasonLabel="Why this change"
      required
      minLength={DECISION_MIN}
      maxLength={DECISION_MAX}
      onConfirm={async (reason) => {
        const result = await activateScoringModel({ modelId, reason });
        if (result.ok) toast.success(`Version ${version} is now active.`);
        return result;
      }}
    />
  );
}
