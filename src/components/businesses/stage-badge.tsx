import { CheckIcon } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { BUSINESS_STAGES, type BusinessStage } from "@/lib/data/queries";
import { cn } from "@/lib/utils";

/*
 * The relationship stage, as CRM pipelines show it: a pill in the colour of
 * the stage's phase with the step number, a segmented meter, and the whole
 * path in a tooltip. The label always carries the meaning; colour only groups
 * the steps into phases.
 */

export type StagePhase = "prospect" | "outreach" | "onboarding" | "disputing" | "billing" | "client";

/** Phase colours from the chart palette (`--viz-*`), checked for colour-vision separation. */
export const PHASES: Record<StagePhase, { label: string; color: string }> = {
  prospect: { label: "Prospect", color: "var(--color-foreground-lighter)" },
  outreach: { label: "Outreach", color: "var(--viz-1)" },
  onboarding: { label: "Onboarding", color: "var(--viz-7)" },
  disputing: { label: "Disputing reviews", color: "var(--viz-2)" },
  billing: { label: "Billing", color: "var(--viz-5)" },
  client: { label: "Client", color: "var(--viz-6)" },
};

export const STAGE_META: Record<BusinessStage, { step: number; label: string; phase: StagePhase; detail: string }> = {
  none: { step: 0, label: "Not contacted", phase: "prospect", detail: "No collaboration email has been sent yet." },
  contacted: {
    step: 1,
    label: "Email sent",
    phase: "outreach",
    detail: "A collaboration email proposing to work together on policy-violating reviews was sent.",
  },
  replied: { step: 2, label: "Replied", phase: "outreach", detail: "The business replied to our email." },
  agreed: { step: 3, label: "Agreement signed", phase: "onboarding", detail: "The business accepted an agreement through the secure link." },
  documents: { step: 4, label: "Documents verified", phase: "onboarding", detail: "Authority to act for the business was verified from its documents." },
  submitted: { step: 5, label: "Reported to Google", phase: "disputing", detail: "At least one review was reported to Google." },
  processing: { step: 6, label: "Processing reviews", phase: "disputing", detail: "Google is deciding on reported reviews, or outcomes are being recorded." },
  invoiced: { step: 7, label: "Invoiced", phase: "billing", detail: "An invoice was issued and is awaiting payment." },
  paid: { step: 8, label: "Payment received", phase: "billing", detail: "A payment was received on an issued invoice." },
  client: { step: 9, label: "Client", phase: "client", detail: "An active client with an invoice paid in full." },
};

export const STAGE_STEPS = 9;
const STEPS = BUSINESS_STAGES.filter((s) => s !== "none");

/** Colours for a phase: a tinted fill, a readable ink and the solid dot. */
export function phaseStyle(phase: StagePhase) {
  const color = PHASES[phase].color;
  return {
    dot: color,
    fill: `color-mix(in srgb, ${color} 13%, var(--card))`,
    ink: `color-mix(in srgb, ${color} 62%, var(--foreground))`,
    border: `color-mix(in srgb, ${color} 30%, transparent)`,
  };
}

export function StageBadge({ stage, meter = true, className }: { stage: BusinessStage | undefined; meter?: boolean; className?: string }) {
  if (!stage) {
    return <span className="text-xs text-foreground-lighter">Not available</span>;
  }
  const meta = STAGE_META[stage];
  const style = phaseStyle(meta.phase);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className={cn("inline-flex w-36 flex-col gap-1.5 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring", className)} tabIndex={0}>
          <span
            className="inline-flex h-6 max-w-full items-center gap-1.5 self-start rounded-full border pr-1 pl-2 text-xs font-medium"
            style={{ backgroundColor: style.fill, color: style.ink, borderColor: style.border }}
          >
            <span aria-hidden className="size-1.5 shrink-0 rounded-full" style={{ backgroundColor: style.dot }} />
            <span className="truncate">{meta.label}</span>
            {meta.step > 0 ? (
              <span className="rounded-full bg-card/70 px-1.5 text-[10px] leading-4 tabular-nums" aria-hidden>
                {meta.step}/{STAGE_STEPS}
              </span>
            ) : null}
          </span>
          {meter && meta.step > 0 ? <StageMeter step={meta.step} /> : null}
          <span className="sr-only">
            , step {meta.step} of {STAGE_STEPS}. {meta.detail}
          </span>
        </span>
      </TooltipTrigger>
      <TooltipContent side="right" className="w-64 flex-col items-stretch gap-0 p-3">
        <StagePath stage={stage} />
      </TooltipContent>
    </Tooltip>
  );
}

/** Nine segments, filled to the current step in each step's phase colour. */
export function StageMeter({ step }: { step: number }) {
  return (
    <span aria-hidden className="flex w-full gap-0.5">
      {STEPS.map((s, i) => (
        <span
          key={s}
          className="h-1 flex-1 rounded-full bg-surface-300"
          style={i < step ? { backgroundColor: PHASES[STAGE_META[s].phase].color } : undefined}
        />
      ))}
    </span>
  );
}

/** The whole path with the steps done, the current one and those ahead. */
export function StagePath({ stage }: { stage: BusinessStage }) {
  const current = STAGE_META[stage];
  return (
    <div className="space-y-2">
      <div>
        <p className="text-[10px] font-semibold tracking-wide uppercase" style={{ color: phaseStyle(current.phase).ink }}>
          {PHASES[current.phase].label}
          {current.step > 0 ? ` · step ${current.step} of ${STAGE_STEPS}` : ""}
        </p>
        <p className="text-xs font-semibold">{current.label}</p>
        <p className="text-[11px] text-foreground-light">{current.detail}</p>
      </div>
      <ol className="space-y-1">
        {STEPS.map((s) => {
          const meta = STAGE_META[s];
          const done = meta.step < current.step;
          const now = meta.step === current.step;
          return (
            <li key={s} className={cn("flex items-center gap-2 text-[11px]", !done && !now && "text-foreground-lighter")}>
              <span
                aria-hidden
                className="flex size-3.5 shrink-0 items-center justify-center rounded-full border border-border-strong"
                style={done || now ? { backgroundColor: PHASES[meta.phase].color, borderColor: PHASES[meta.phase].color } : undefined}
              >
                {done ? <CheckIcon className="size-2.5 text-white" strokeWidth={3} /> : now ? <span className="size-1.5 rounded-full bg-white" /> : null}
              </span>
              <span className={cn(now && "font-semibold")}>
                {meta.label}
                <span className="sr-only">{done ? " (done)" : now ? " (current)" : " (ahead)"}</span>
              </span>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
