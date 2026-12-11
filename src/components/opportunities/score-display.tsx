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
    <ul className="space-y-0.5 text-xs text-foreground-light">
      {flags.map((f) => (
        <li key={f}>{SCORE_FLAG_LABELS[f as ScoreFlag] ?? f}</li>
      ))}
    </ul>
  );
}

const COST_LABELS: Record<string, string> = {
  acquisition: "Acquisition (data, contact, emails)",
  negotiation: "Negotiation (AI and staff time)",
  delivery: "Service delivery (assessment and reporting)",
  monitoring: "Outcome monitoring",
  collection: "Invoicing and collection",
};

/** One score: components with their weights, the stage probabilities it used, and the expected economics. */
export function ScoreBreakdown({ score, weights }: { score: OpportunityScore; weights: Record<string, number> | null }) {
  const totalWeight = weights ? SCORE_COMPONENTS.reduce((sum, c) => sum + (weights[c] ?? 0), 0) : 0;
  const costs = Object.entries(score.expected_costs);
  const totalCosts = costs.reduce((sum, [, v]) => sum + v, 0);
  return (
    <div className="grid gap-6 xl:grid-cols-2">
      <div>
        <h3 className="mb-2 text-sm font-medium">Components (0–100)</h3>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Component</TableHead>
              <TableHead className="text-right">Value</TableHead>
              {weights ? <TableHead className="text-right">Weight</TableHead> : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {SCORE_COMPONENTS.map((c) => (
              <TableRow key={c}>
                <TableCell>{SCORE_COMPONENT_LABELS[c]}</TableCell>
                <TableCell className="text-right tabular-nums">{score.components[c] ?? "—"}</TableCell>
                {weights ? (
                  <TableCell className="text-right tabular-nums text-foreground-light">
                    {totalWeight > 0 ? `${Math.round((100 * (weights[c] ?? 0)) / totalWeight)}%` : "—"}
                  </TableCell>
                ) : null}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <div className="space-y-6">
        <div>
          <h3 className="mb-2 text-sm font-medium">Stage probabilities used</h3>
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
          {typeof score.probabilities.agreement_chain === "number" ? (
            <p className="mt-2 text-xs text-foreground-light">
              P(agreement) = P(delivered) × P(reply | delivered) × P(positive | reply) × P(agreement | positive) ={" "}
              {(score.probabilities.agreement_chain * 100).toFixed(2)}%. P(suitable prospect) feeds the historical
              conversion component only; it is not multiplied into the expected value.
            </p>
          ) : null}
        </div>
        <div>
          <h3 className="mb-2 text-sm font-medium">Expected economics</h3>
          <dl className="space-y-1 text-sm">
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
            <div className="flex justify-between gap-4 border-t pt-1">
              <dt className="text-foreground-light">Expected contribution</dt>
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
