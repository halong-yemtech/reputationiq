import { ArrowRightIcon, type LucideIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface FlowStage {
  key: string;
  label: string;
  value: number;
  /** Text shown instead of the number (e.g. a formatted amount); the bar still uses `value`. */
  display?: ReactNode;
  hint?: ReactNode;
  icon?: LucideIcon;
  href?: string;
}

const pct = (v: number) => (v >= 0.995 ? "100%" : v >= 0.1 ? `${Math.round(v * 100)}%` : `${(v * 100).toFixed(1)}%`);

/**
 * Ordered stages a record moves through (lead → client), as one connected
 * strip: each stage has its count and a bar sized against the largest stage,
 * and the join between two stages shows the share that carried on. Every
 * number is written out, so the bars are never the only way to read it.
 */
export function StageFlow({ stages, label, className }: { stages: readonly FlowStage[]; label: string; className?: string }) {
  const max = Math.max(...stages.map((s) => s.value), 0);
  return (
    <ol
      aria-label={label}
      className={cn(
        "grid overflow-visible rounded-xl border bg-card shadow-card",
        "divide-y lg:grid-flow-col lg:auto-cols-fr lg:divide-x lg:divide-y-0",
        className,
      )}
    >
      {stages.map((stage, i) => {
        const prev = i > 0 ? stages[i - 1]! : undefined;
        const share = prev && prev.value > 0 ? stage.value / prev.value : null;
        const Icon = stage.icon;
        const body = (
          <>
            <div className="flex items-center gap-2">
              {Icon ? (
                <span aria-hidden className="flex size-6 shrink-0 items-center justify-center rounded-md bg-surface-200 text-foreground-light">
                  <Icon className="size-3.5" />
                </span>
              ) : null}
              <span className="truncate text-xs font-medium text-foreground-light">{stage.label}</span>
            </div>
            <p className="mt-2 text-2xl leading-7 font-semibold tracking-tight text-foreground tabular-nums">
              {stage.display ?? stage.value.toLocaleString("en-AU")}
            </p>
            <div aria-hidden className="mt-3 h-1.5 overflow-hidden rounded-full bg-surface-200">
              <div
                className="h-full rounded-full bg-brand transition-[width] duration-500"
                style={{ width: max > 0 ? `${Math.max(stage.value > 0 ? 3 : 0, (stage.value / max) * 100)}%` : "0%" }}
              />
            </div>
            {stage.hint ? <div className="mt-2 text-[11px] text-foreground-lighter">{stage.hint}</div> : null}
          </>
        );
        return (
          <li key={stage.key} className="relative min-w-0">
            {prev ? (
              <span
                className={cn(
                  "absolute z-10 inline-flex items-center gap-1 rounded-full border bg-card px-1.5 py-0.5 text-[11px] font-medium text-foreground-light tabular-nums shadow-card",
                  "top-0 left-4 -translate-y-1/2 lg:top-1/2 lg:left-0 lg:-translate-x-1/2",
                )}
                title={share === null ? `Nothing at ${prev.label} to compare with` : `${pct(share)} of ${prev.label}`}
              >
                <ArrowRightIcon aria-hidden className="size-3 text-foreground-lighter max-lg:rotate-90" />
                {share === null ? "–" : pct(share)}
                <span className="sr-only"> of {prev.label}</span>
              </span>
            ) : null}
            {stage.href ? (
              <Link
                href={stage.href}
                className="m-1 block h-[calc(100%-0.5rem)] rounded-lg p-3 transition-colors outline-none hover:bg-surface-75 focus-visible:ring-2 focus-visible:ring-ring/50 lg:pl-4"
              >
                {body}
              </Link>
            ) : (
              <div className="h-full p-4 lg:pl-5">{body}</div>
            )}
          </li>
        );
      })}
    </ol>
  );
}
