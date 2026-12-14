import { CheckIcon, CircleAlertIcon, XIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface LifecycleStep {
  key: string;
  label: string;
  description?: string;
}

export type StepperState = "active" | "attention" | "done" | "stopped";

/**
 * Where a record is in a fixed sequence of steps: completed steps carry a
 * tick, the current step a ring (or a warning / cross when it needs attention
 * or stopped there), later steps stay faint. `note` explains the current step
 * in words, so the state never depends on colour or icon alone.
 */
export function LifecycleStepper({
  steps,
  index,
  state,
  note,
  label,
  className,
}: {
  steps: readonly LifecycleStep[];
  /** The current (or stopped-at) step. */
  index: number;
  state: StepperState;
  note?: ReactNode;
  label: string;
  className?: string;
}) {
  const statusWord = state === "done" ? "Complete" : state === "stopped" ? "Stopped" : state === "attention" ? "Needs attention" : "Current step";
  return (
    <section aria-label={label} className={cn("rounded-xl border bg-card px-4 py-3.5 shadow-card", className)}>
      <ol className="grid gap-3 sm:grid-flow-col sm:auto-cols-fr sm:gap-0">
        {steps.map((step, i) => {
          const done = i < index || (state === "done" && i === index);
          const current = i === index && state !== "done";
          const reached = i <= index;
          return (
            <li key={step.key} className="relative flex items-start gap-3 sm:flex-col sm:items-stretch sm:gap-2">
              {/* The joining line to the next step: solid up to where the case has reached. */}
              {i < steps.length - 1 ? (
                <span
                  aria-hidden
                  className={cn(
                    "absolute hidden h-0.5 rounded-full sm:block",
                    "top-3 right-0 left-8",
                    i < index ? "bg-brand" : "bg-border",
                  )}
                />
              ) : null}
              <span
                aria-hidden
                className={cn(
                  "relative z-10 flex size-6 shrink-0 items-center justify-center rounded-full border-2 bg-card text-[11px] font-semibold tabular-nums",
                  done && "border-brand-button bg-brand-button text-brand-button-foreground",
                  current && state === "active" && "border-brand text-brand ring-4 ring-brand/15",
                  current && state === "attention" && "border-warning text-warning ring-4 ring-warning/15",
                  current && state === "stopped" && "border-destructive text-destructive",
                  !reached && "border-border text-foreground-muted",
                )}
              >
                {done ? (
                  <CheckIcon className="size-3.5" strokeWidth={3} />
                ) : current && state === "stopped" ? (
                  <XIcon className="size-3.5" strokeWidth={3} />
                ) : current && state === "attention" ? (
                  <CircleAlertIcon className="size-3.5" strokeWidth={2.5} />
                ) : (
                  i + 1
                )}
              </span>
              <div className="min-w-0 sm:pr-3">
                <p
                  className={cn(
                    "text-[13px] leading-5 font-medium",
                    current ? "text-foreground" : done ? "text-foreground-light" : "text-foreground-lighter",
                  )}
                >
                  {step.label}
                  {current || (state === "done" && i === index) ? <span className="sr-only"> ({statusWord})</span> : null}
                </p>
                {step.description ? <p className="text-[11px] leading-4 text-foreground-lighter">{step.description}</p> : null}
              </div>
            </li>
          );
        })}
      </ol>
      {note ? (
        <p
          className={cn(
            "mt-3 border-t pt-2.5 text-xs",
            state === "stopped" ? "text-destructive" : state === "attention" ? "text-warning" : "text-foreground-light",
          )}
        >
          {note}
        </p>
      ) : null}
    </section>
  );
}
