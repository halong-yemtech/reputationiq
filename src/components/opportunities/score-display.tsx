import { InfoIcon } from "lucide-react";
import { StatusBadge, toneForStatus } from "@/components/common/status-badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { OpportunityScore } from "@/lib/data/queries";
import {
  SCORE_COMPONENT_LABELS,
  SCORE_COMPONENTS,
  SCORE_FLAG_LABELS,
  type ScoreFlag,
} from "@/lib/intelligence/scoring";
import { PROBABILITY_STAGES } from "@/lib/intelligence/stages";
import { formatAudMicros } from "@/lib/money";

const COMPLIANCE_LABELS: Record<string, string> = {
  eligible: "Eligible",
  needs_review: "Needs review",
  ineligible: "Ineligible",
};

export function complianceLabel(value: string): string {
  return COMPLIANCE_LABELS[value] ?? value;
}

/** Compliance is shown apart from the score, and with words, never colour alone. */
export function ComplianceBadge({ status }: { status: string }) {
  return <StatusBadge tone={toneForStatus(status)}>{complianceLabel(status)}</StatusBadge>;
}

export function ScoreFlags({ flags }: { flags: readonly string[] }) {
  if (flags.length === 0) return null;
  return (
    <ul className="space-y-1 text-xs text-foreground-light">
      {flags.map((f) => (
        <li key={f} className="flex items-start gap-1.5">
          <InfoIcon className="mt-px size-3 shrink-0 text-warning" aria-hidden />
          <span>{SCORE_FLAG_LABELS[f as ScoreFlag] ?? f}</span>
        </li>
      ))}
    </ul>
  );
}

/** A 0–100 score as a number with a small bar (the number is always shown). */
export function ScoreMeter({ score, size = "sm" }: { score: number | null; size?: "sm" | "lg" }) {
  if (score === null) return <span className="text-foreground-lighter">Not scored</span>;
  const width = Math.max(0, Math.min(100, score));
  return (
    <span className="inline-flex items-center gap-2" title={`Score ${score} out of 100`}>
      <span className={size === "lg" ? "text-3xl font-semibold tracking-tight text-foreground tabular-nums" : "font-semibold text-foreground tabular-nums"}>
        {score}
      </span>
      <span className={size === "lg" ? "h-2 w-24 overflow-hidden rounded-full bg-surface-200" : "h-1.5 w-12 overflow-hidden rounded-full bg-surface-200"} aria-hidden>
        <span className="block h-full rounded-full bg-brand" style={{ width: `${width}%` }} />
      </span>
    </span>
  );
}

const COST_LABELS: Record<string, string> = {
  acquisition: "Acquisition (data, contact, emails)",
  negotiation: "Negotiation (AI and staff time)",
  delivery: "Service delivery (assessment and reporting)",
  monitoring: "Outcome monitoring",
  collection: "Invoicing and collection",
};

/**
 * One score: components with their weights, the stage probabilities it used,
 * and the expected economics. Render it outside CardContent (tables there
 * bleed to the card edges); the tables are framed here instead.
 */
export function ScoreBreakdown({ score, weights }: { score: OpportunityScore; weights: Record<string, number> | null }) {
  const totalWeight = weights ? SCORE_COMPONENTS.reduce((sum, c) => sum + (weights[c] ?? 0), 0) : 0;
  const costs = Object.entries(score.expected_costs);
  const totalCosts = costs.reduce((sum, [, v]) => sum + v, 0);
  return (
    <div className="grid gap-6 xl:grid-cols-2">
      <div>
        <h3 className="mb-2 text-[13px] font-semibold text-foreground">Components (0–100)</h3>
        <div className="overflow-hidden rounded-lg border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Component</TableHead>
                <TableHead className="text-right">Value</TableHead>
                {weights ? <TableHead className="text-right">Weight</TableHead> : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {SCORE_COMPONENTS.map((c) => {
                const value = score.components[c];
                return (
                  <TableRow key={c}>
                    <TableCell>{SCORE_COMPONENT_LABELS[c]}</TableCell>
                    <TableCell className="text-right">
                      {value === undefined ? (
                        "—"
                      ) : (
                        <span className="inline-flex items-center justify-end gap-2">
                          <span className="hidden h-1.5 w-16 overflow-hidden rounded-full bg-surface-200 sm:block" aria-hidden>
                            <span className="block h-full rounded-full bg-brand" style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />
                          </span>
                          <span className="w-7 tabular-nums">{value}</span>
                        </span>
                      )}
                    </TableCell>
                    {weights ? (
                      <TableCell className="text-right tabular-nums text-foreground-light">
                        {totalWeight > 0 ? `${Math.round((100 * (weights[c] ?? 0)) / totalWeight)}%` : "—"}
                      </TableCell>
                    ) : null}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </div>
      </div>
      <div className="space-y-6">
        <div>
          <h3 className="mb-2 text-[13px] font-semibold text-foreground">Stage probabilities used</h3>
          <div className="overflow-hidden rounded-lg border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Stage</TableHead>
                  <TableHead className="text-right">Estimate</TableHead>
                  <TableHead>Source</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {PROBABILITY_STAGES.map((s) => {
                  const p = score.probabilities[s.key];
                  if (!p || typeof p === "number") return null;
                  return (
                    <TableRow key={s.key}>
                      <TableCell className="whitespace-normal">
                        {s.label}
                        <div className="text-xs text-foreground-lighter">{s.condition}</div>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{(p.mean * 100).toFixed(1)}%</TableCell>
                      <TableCell className="text-xs text-foreground-light">
                        {p.n === 0 ? "Prior only (assumption)" : `${p.segment_type}, n = ${p.n}`}
                        {p.n > 0 && p.low_evidence ? <div className="text-warning">Little data</div> : null}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
          {typeof score.probabilities.agreement_chain === "number" ? (
            <p className="mt-2 text-xs text-foreground-light">
              P(agreement) = P(delivered) × P(reply | delivered) × P(positive | reply) × P(agreement | positive) ={" "}
              {(score.probabilities.agreement_chain * 100).toFixed(2)}%. P(suitable prospect) feeds the historical
              conversion component only; it is not multiplied into the expected value.
            </p>
          ) : null}
        </div>
        <div>
          <h3 className="mb-2 text-[13px] font-semibold text-foreground">Expected economics</h3>
          <dl className="space-y-1.5 rounded-lg border bg-surface-100 p-3 text-sm">
            <div className="flex justify-between gap-4">
              <dt className="text-foreground-light">Expected cases (retrieved reviews only)</dt>
              <dd className="tabular-nums">{score.expected_cases.toFixed(2)}</dd>
            </div>
            <div className="flex justify-between gap-4">
              <dt className="text-foreground-light">Expected revenue</dt>
              <dd className="tabular-nums">{formatAudMicros(score.expected_revenue_micros)}</dd>
            </div>
            {costs.map(([k, v]) => (
              <div key={k} className="flex justify-between gap-4 pl-3">
                <dt className="text-foreground-lighter">{COST_LABELS[k] ?? k}</dt>
                <dd className="tabular-nums text-foreground-light">−{formatAudMicros(v)}</dd>
              </div>
            ))}
            <div className="flex justify-between gap-4 border-t pt-1.5">
              <dt className="font-medium text-foreground">Expected contribution</dt>
              <dd className="font-medium tabular-nums">{formatAudMicros(score.expected_contribution_micros)}</dd>
            </div>
          </dl>
          <p className="mt-2 text-xs text-foreground-lighter">
            Total expected costs {formatAudMicros(totalCosts)}. Planning figures for ranking only: they are not a price or
            a quote.
          </p>
        </div>
      </div>
    </div>
  );
}
