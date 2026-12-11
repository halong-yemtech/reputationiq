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
    <div className="space-y-0.5 text-xs">
      <div>
        <span className="font-medium tabular-nums">Score {score.toFixed(2)}</span>
        {signals.name_similarity !== undefined ? (
          <span className="text-foreground-light"> · name similarity {Math.round(signals.name_similarity * 100)}%</span>
        ) : null}
      </div>
      {same.length > 0 ? <div className="text-foreground-light">Same {same.join(", ")}</div> : null}
      {differs.length > 0 ? <div className="text-foreground-lighter">Differs or missing: {differs.join(", ")}</div> : null}
    </div>
  );
}
