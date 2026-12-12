import { CheckIcon, MinusIcon } from "lucide-react";
import type { MatchCandidateRow } from "@/lib/data/queries";

type Signals = MatchCandidateRow["signals"];

const FLAGS = [
  ["same_phone", "phone"],
  ["same_domain", "website"],
  ["same_abn", "ABN"],
  ["same_postcode", "postcode"],
  ["same_street", "street"],
] as const;

/** Why two records were paired, in words (matching never relies on colour). */
export function MatchSignals({ score, signals }: { score: number; signals: Signals }) {
  const same = FLAGS.filter(([key]) => signals[key] === true).map(([, label]) => label);
  const differs = FLAGS.filter(([key]) => signals[key] === false).map(([, label]) => label);
  return (
    <div className="space-y-1 text-xs">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="inline-flex h-5 items-center rounded-md border border-border-strong bg-surface-200 px-1.5 font-medium text-foreground tabular-nums">
          Score {score.toFixed(2)}
        </span>
        {signals.name_similarity !== undefined ? (
          <span className="text-foreground-light">Name similarity {Math.round(signals.name_similarity * 100)}%</span>
        ) : null}
      </div>
      {same.length > 0 ? (
        <div className="flex items-start gap-1 text-foreground-light">
          <CheckIcon className="mt-px size-3.5 shrink-0 text-brand-link" aria-hidden />
          <span>Same {same.join(", ")}</span>
        </div>
      ) : null}
      {differs.length > 0 ? (
        <div className="flex items-start gap-1 text-foreground-lighter">
          <MinusIcon className="mt-px size-3.5 shrink-0" aria-hidden />
          <span>Differs or missing: {differs.join(", ")}</span>
        </div>
      ) : null}
    </div>
  );
}
