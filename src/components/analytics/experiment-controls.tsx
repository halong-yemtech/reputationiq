"use client";

import {
  BanIcon,
  CalculatorIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CircleStopIcon,
  ClipboardCheckIcon,
  MegaphoneIcon,
  PlayIcon,
  PlusIcon,
  SigmaIcon,
  SplitIcon,
  TargetIcon,
  Trash2Icon,
  type LucideIcon,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { EmptyState } from "@/components/common/empty-state";
import { ReasonDialog } from "@/components/common/reason-dialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { sampleSizeTwoProportions } from "@/lib/statistics/abtest";
import { createExperiment, updateExperimentStatus } from "@/server/actions/analytics";

const METRICS = [
  { key: "reply", label: "Reply" },
  { key: "positive_reply", label: "Positive reply" },
  { key: "agreement", label: "Agreement" },
] as const;
type Metric = (typeof METRICS)[number]["key"];

export interface ExperimentFormChoices {
  campaigns: { id: string; name: string; status: string; control_version_id: string | null }[];
  versions: { id: string; label: string; category: string }[];
}

/** Heading for a group of fields in the registration form. */
function FormSection({ icon: Icon, title, children }: { icon: LucideIcon; title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3">
      <h3 className="flex items-center gap-2 text-[13px] font-semibold text-foreground">
        <Icon className="size-4 text-foreground-lighter" aria-hidden />
        {title}
      </h3>
      {children}
    </section>
  );
}

interface ArmDraft {
  label: string;
  templateVersionId: string;
  weight: string;
}

/**
 * Pre-registration (STATISTICAL_MODELS.md §8.1): hypothesis, primary metric,
 * effect size, α and power are fixed before the experiment starts, and the
 * sample size is computed from them. Arm A is the campaign's current first
 * email; variants replace that email's template for their share of prospects.
 */
export function ExperimentForm({ choices }: { choices: ExperimentFormChoices }) {
  const router = useRouter();
  const [campaignId, setCampaignId] = useState("");
  const [values, setValues] = useState({
    name: "",
    hypothesis: "",
    primaryMetric: "reply" as Metric,
    secondaryMetrics: [] as Metric[],
    baselineRate: "5",
    minimumDetectableEffect: "2",
    alpha: "0.05",
    power: "0.8",
    minDurationDays: "14",
  });
  const [arms, setArms] = useState<ArmDraft[]>([
    { label: "Current email", templateVersionId: "", weight: "1" },
    { label: "Variant B", templateVersionId: "", weight: "1" },
  ]);
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const campaign = choices.campaigns.find((c) => c.id === campaignId);
  const controlLabel = choices.versions.find((v) => v.id === campaign?.control_version_id)?.label ?? "the campaign's first email";
  const set = (key: keyof typeof values) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
    setValues((v) => ({ ...v, [key]: e.target.value }));

  const sampleSize = useMemo(() => {
    const p1 = Number(values.baselineRate) / 100;
    const p2 = p1 + Number(values.minimumDetectableEffect) / 100;
    if (!(p1 > 0 && p2 < 1 && p2 > p1)) return null;
    return sampleSizeTwoProportions(p1, p2, Number(values.alpha), Number(values.power));
  }, [values.baselineRate, values.minimumDetectableEffect, values.alpha, values.power]);

  const submit = () =>
    start(async () => {
      setErrors({});
      setError(null);
      const payload = {
        ...values,
        campaignId,
        arms: arms.map((a, i) => ({ ...a, templateVersionId: i === 0 ? (campaign?.control_version_id ?? "") : a.templateVersionId })),
      };
      const r = await createExperiment(payload);
      if (r.ok) {
        toast.success("Experiment registered as a draft. Start it when you are ready.");
        router.push(`/analytics/experiments/${r.data}`);
      } else {
        setErrors(r.fieldErrors ?? {});
        setError(r.error);
      }
    });

  if (choices.campaigns.length === 0) {
    return (
      <EmptyState
        icon={MegaphoneIcon}
        title="No campaign to test"
        description="No active or draft campaign has a first email to test. Create a campaign first."
        className="py-8"
      />
    );
  }

  return (
    <form
      className="space-y-6"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <FormSection icon={TargetIcon} title="What you are testing">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field data-invalid={Boolean(errors.name)}>
            <FieldLabel htmlFor="exp-name">Name</FieldLabel>
            <Input id="exp-name" value={values.name} onChange={set("name")} maxLength={120} />
            <FieldError>{errors.name?.[0]}</FieldError>
          </Field>
          <Field data-invalid={Boolean(errors.campaignId)}>
            <FieldLabel htmlFor="exp-campaign">Campaign</FieldLabel>
            <Select value={campaignId} onValueChange={setCampaignId}>
              <SelectTrigger id="exp-campaign">
                <SelectValue placeholder="Choose a campaign" />
              </SelectTrigger>
              <SelectContent>
                {choices.campaigns.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.name} ({c.status})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <FieldError>{errors.campaignId?.[0]}</FieldError>
          </Field>
        </div>
        <Field data-invalid={Boolean(errors.hypothesis)}>
          <FieldLabel htmlFor="exp-hypothesis">Hypothesis</FieldLabel>
          <Textarea id="exp-hypothesis" rows={2} maxLength={2000} value={values.hypothesis} onChange={set("hypothesis")} />
          <FieldDescription>What you expect to change and why. It cannot be edited once the experiment starts.</FieldDescription>
          <FieldError>{errors.hypothesis?.[0]}</FieldError>
        </Field>
      </FormSection>
      <FormSection icon={SigmaIcon} title="Statistical plan">
        <div className="grid gap-3 sm:grid-cols-3">
          <Field>
            <FieldLabel htmlFor="exp-metric">Primary metric</FieldLabel>
            <Select value={values.primaryMetric} onValueChange={(v) => setValues((s) => ({ ...s, primaryMetric: v as Metric }))}>
              <SelectTrigger id="exp-metric">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {METRICS.map((m) => (
                  <SelectItem key={m.key} value={m.key}>
                    {m.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field data-invalid={Boolean(errors.baselineRate)}>
            <FieldLabel htmlFor="exp-baseline">Baseline rate (%)</FieldLabel>
            <Input id="exp-baseline" inputMode="decimal" value={values.baselineRate} onChange={set("baselineRate")} maxLength={6} />
            <FieldError>{errors.baselineRate?.[0]}</FieldError>
          </Field>
          <Field data-invalid={Boolean(errors.minimumDetectableEffect)}>
            <FieldLabel htmlFor="exp-mde">Minimum detectable effect (points)</FieldLabel>
            <Input id="exp-mde" inputMode="decimal" value={values.minimumDetectableEffect} onChange={set("minimumDetectableEffect")} maxLength={6} />
            <FieldError>{errors.minimumDetectableEffect?.[0]}</FieldError>
          </Field>
          <Field>
            <FieldLabel htmlFor="exp-alpha">Significance level α</FieldLabel>
            <Select value={values.alpha} onValueChange={(v) => setValues((s) => ({ ...s, alpha: v }))}>
              <SelectTrigger id="exp-alpha">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {["0.01", "0.05", "0.1"].map((a) => (
                  <SelectItem key={a} value={a}>
                    {a}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field>
            <FieldLabel htmlFor="exp-power">Power</FieldLabel>
            <Select value={values.power} onValueChange={(v) => setValues((s) => ({ ...s, power: v }))}>
              <SelectTrigger id="exp-power">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {["0.8", "0.9"].map((p) => (
                  <SelectItem key={p} value={p}>
                    {p}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field data-invalid={Boolean(errors.minDurationDays)}>
            <FieldLabel htmlFor="exp-days">Minimum duration (days)</FieldLabel>
            <Input id="exp-days" inputMode="numeric" value={values.minDurationDays} onChange={set("minDurationDays")} maxLength={3} />
            <FieldError>{errors.minDurationDays?.[0]}</FieldError>
          </Field>
        </div>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium text-foreground">Secondary metrics (reported, not used to decide)</legend>
          <div className="flex flex-wrap gap-4">
            {METRICS.filter((m) => m.key !== values.primaryMetric).map((m) => (
              <label key={m.key} className="flex items-center gap-2 text-sm text-foreground-light">
                <Checkbox
                  checked={values.secondaryMetrics.includes(m.key)}
                  onCheckedChange={(checked) =>
                    setValues((s) => ({
                      ...s,
                      secondaryMetrics: checked ? [...s.secondaryMetrics, m.key] : s.secondaryMetrics.filter((x) => x !== m.key),
                    }))
                  }
                />
                {m.label}
              </label>
            ))}
          </div>
        </fieldset>
        <p className="flex items-start gap-2.5 rounded-lg border bg-surface-100 px-3.5 py-2.5 text-[13px] text-foreground-light" aria-live="polite">
          <CalculatorIcon className="mt-0.5 size-4 shrink-0 text-foreground-lighter" aria-hidden />
          <span>
            {sampleSize
              ? `Planned sample: ${sampleSize.toLocaleString("en-AU")} prospects per arm, counted when their first email is queued (two-sided, α ${values.alpha}, power ${values.power}).`
              : "Enter a baseline and an effect that keep both rates between 0% and 100%."}
          </span>
        </p>
      </FormSection>
      <fieldset className="space-y-3">
        <legend className="mb-3 flex items-center gap-2 text-[13px] font-semibold text-foreground">
          <SplitIcon className="size-4 text-foreground-lighter" aria-hidden />
          Arms
        </legend>
        {arms.map((arm, i) => (
          <div key={i} className="grid items-end gap-3 rounded-lg border bg-surface-100 p-3 sm:grid-cols-[6rem_1fr_2fr_5rem_auto]">
            <div className="pb-2 text-sm font-medium text-foreground-light">{i === 0 ? "A (control)" : `${"ABCD"[i]} (variant)`}</div>
            <Field data-invalid={Boolean(errors[`arms.${i}.label`])}>
              <FieldLabel htmlFor={`arm-label-${i}`}>Label</FieldLabel>
              <Input
                id={`arm-label-${i}`}
                value={arm.label}
                maxLength={80}
                onChange={(e) => setArms((list) => list.map((a, j) => (j === i ? { ...a, label: e.target.value } : a)))}
              />
            </Field>
            {i === 0 ? (
              <Field>
                <FieldLabel>Template version</FieldLabel>
                <p className="py-2 text-sm text-foreground-light">{campaign ? controlLabel : "Choose a campaign"}</p>
              </Field>
            ) : (
              <Field data-invalid={Boolean(errors[`arms.${i}.templateVersionId`])}>
                <FieldLabel htmlFor={`arm-version-${i}`}>Template version</FieldLabel>
                <Select
                  value={arm.templateVersionId}
                  onValueChange={(v) => setArms((list) => list.map((a, j) => (j === i ? { ...a, templateVersionId: v } : a)))}
                >
                  <SelectTrigger id={`arm-version-${i}`}>
                    <SelectValue placeholder="Approved version" />
                  </SelectTrigger>
                  <SelectContent>
                    {choices.versions
                      .filter((v) => v.id !== campaign?.control_version_id)
                      .map((v) => (
                        <SelectItem key={v.id} value={v.id}>
                          {v.label}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
                <FieldError>{errors[`arms.${i}.templateVersionId`]?.[0]}</FieldError>
              </Field>
            )}
            <Field data-invalid={Boolean(errors[`arms.${i}.weight`])}>
              <FieldLabel htmlFor={`arm-weight-${i}`}>Weight</FieldLabel>
              <Input
                id={`arm-weight-${i}`}
                inputMode="numeric"
                maxLength={3}
                value={arm.weight}
                onChange={(e) => setArms((list) => list.map((a, j) => (j === i ? { ...a, weight: e.target.value } : a)))}
              />
            </Field>
            {i >= 2 ? (
              <Button type="button" variant="ghost" size="icon" aria-label={`Remove arm ${"ABCD"[i]}`} onClick={() => setArms((list) => list.filter((_, j) => j !== i))}>
                <Trash2Icon />
              </Button>
            ) : (
              <span />
            )}
          </div>
        ))}
        <FieldError>{errors.arms?.[0]}</FieldError>
        {arms.length < 4 ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setArms((list) => [...list, { label: `Variant ${"ABCD"[list.length]}`, templateVersionId: "", weight: "1" }])}
          >
            <PlusIcon /> Add arm
          </Button>
        ) : null}
      </fieldset>
      {error ? (
        <Alert variant="destructive">
          <CircleAlertIcon />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      <div className="flex items-center justify-end border-t pt-4">
        <Button type="submit" disabled={pending || !campaign}>
          {pending ? <Spinner className="text-current" /> : <ClipboardCheckIcon />}
          {pending ? "Registering…" : "Register experiment"}
        </Button>
      </div>
    </form>
  );
}

export function ExperimentActions({
  experimentId,
  status,
  canComplete,
}: {
  experimentId: string;
  status: "draft" | "running" | "completed" | "stopped" | "cancelled";
  canComplete: boolean;
}) {
  const act = (action: "start" | "complete" | "stop" | "cancel", success: string) => async (reason: string | undefined) => {
    const r = await updateExperimentStatus({ experimentId, action, reason });
    if (r.ok) toast.success(success);
    return r;
  };
  if (status === "draft") {
    return (
      <div className="flex flex-wrap gap-2">
        <ReasonDialog
          trigger={
            <Button size="sm">
              <PlayIcon /> Start experiment
            </Button>
          }
          title="Start this experiment"
          description="Registration locks: the hypothesis, metric, sample size and arms can no longer change. New first emails in the campaign are assigned to arms from now on."
          confirmLabel="Start"
          reasonLabel="Note"
          required={false}
          minLength={0}
          onConfirm={act("start", "Experiment started.")}
        />
        <ReasonDialog
          trigger={
            <Button size="sm" variant="outline">
              <BanIcon /> Cancel
            </Button>
          }
          title="Cancel this draft"
          description="The draft is kept for the record but can never start."
          confirmLabel="Cancel experiment"
          required
          destructive
          onConfirm={act("cancel", "Experiment cancelled.")}
        />
      </div>
    );
  }
  if (status === "running") {
    return (
      <div className="flex flex-wrap gap-2">
        {canComplete ? (
          <ReasonDialog
            trigger={
              <Button size="sm">
                <CircleCheckIcon /> Complete
              </Button>
            }
            title="Complete this experiment"
            description="The planned sample and minimum duration are reached. Assignment stops and the result is final."
            confirmLabel="Complete"
            reasonLabel="Note"
            required={false}
            minLength={0}
            onConfirm={act("complete", "Experiment completed.")}
          />
        ) : null}
        <ReasonDialog
          trigger={
            <Button size="sm" variant="outline">
              <CircleStopIcon /> Stop early
            </Button>
          }
          title="Stop this experiment early"
          description="Stopping before the planned sample means the result is inconclusive by design: no winner is declared from a stopped test."
          confirmLabel="Stop"
          required
          destructive
          onConfirm={act("stop", "Experiment stopped.")}
        />
      </div>
    );
  }
  return null;
}
