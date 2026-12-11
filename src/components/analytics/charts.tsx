"use client";

import {
  Area,
  Bar,
  BarChart,
  CartesianGrid,
  ComposedChart,
  ErrorBar,
  Legend,
  Line,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { formatAudCents } from "@/lib/money";

/*
 * Charts for the analytics pages. Every chart sits beside a table with the
 * exact values, so nothing depends on reading a colour or hovering. Series use
 * the validated --viz-* palette; text uses the theme's text tokens; grid lines
 * are hairlines; bars are at most 24px with a rounded data end.
 */

export type ValueFormat = "percent" | "aud_cents" | "count" | "days";

const formatters: Record<ValueFormat, (v: number) => string> = {
  percent: (v) => `${(v * 100).toFixed(v < 0.1 ? 1 : 0)}%`,
  aud_cents: (v) => formatAudCents(Math.round(v)),
  count: (v) => Math.round(v).toLocaleString("en-AU"),
  days: (v) => `${v.toFixed(v < 10 ? 1 : 0)} d`,
};

const axisFormatters: Record<ValueFormat, (v: number) => string> = {
  percent: (v) => `${Math.round(v * 100)}%`,
  aud_cents: (v) => {
    const dollars = v / 100;
    const abs = Math.abs(dollars);
    if (abs >= 1_000_000) return `$${(dollars / 1_000_000).toFixed(1)}M`;
    if (abs >= 10_000) return `$${Math.round(dollars / 1000)}K`;
    return `$${Math.round(dollars).toLocaleString("en-AU")}`;
  },
  count: (v) => (Math.abs(v) >= 10_000 ? `${Math.round(v / 1000)}K` : Math.round(v).toLocaleString("en-AU")),
  days: (v) => `${Math.round(v)}`,
};

const TICK = { fill: "var(--foreground-lighter)", fontSize: 12 };
const SERIES = ["var(--viz-1)", "var(--viz-2)", "var(--viz-3)"] as const;

function TooltipBox({ title, lines }: { title?: string; lines: { label: string; value: string; color?: string }[] }) {
  return (
    <div className="rounded-md border border-border-strong bg-background px-3 py-2 text-xs shadow-md">
      {title ? <div className="mb-1 font-medium text-foreground">{title}</div> : null}
      {lines.map((l) => (
        <div key={l.label} className="flex items-center gap-2 text-foreground-light">
          {l.color ? <span className="inline-block size-2 rounded-full" style={{ background: l.color }} aria-hidden /> : null}
          <span>{l.label}</span>
          <span className="ml-auto pl-3 tabular-nums text-foreground">{l.value}</span>
        </div>
      ))}
    </div>
  );
}

/** A rate per row with its 95% interval: one series, so no legend; the caption names it. */
export function RateIntervalChart({
  rows,
  caption,
}: {
  rows: { label: string; mean: number; low: number; high: number; n: number }[];
  caption: string;
}) {
  const data = rows.map((r) => ({ ...r, err: [r.mean - r.low, r.high - r.mean] as [number, number] }));
  return (
    <figure className="space-y-2">
      <figcaption className="text-xs text-foreground-lighter">{caption}</figcaption>
      <div style={{ height: Math.max(120, rows.length * 36 + 40) }}>
        <ResponsiveContainer>
          <BarChart data={data} layout="vertical" margin={{ top: 4, right: 24, bottom: 4, left: 8 }} barSize={16}>
            <CartesianGrid stroke="var(--border-muted)" horizontal={false} />
            <XAxis type="number" domain={[0, 1]} tickFormatter={axisFormatters.percent} tick={TICK} stroke="var(--border)" tickLine={false} />
            <YAxis type="category" dataKey="label" width={150} tick={TICK} stroke="var(--border)" tickLine={false} />
            <Tooltip
              cursor={{ fill: "var(--surface-200)" }}
              content={({ active, payload }) => {
                const d = active ? (payload?.[0]?.payload as (typeof data)[number] | undefined) : undefined;
                if (!d) return null;
                return (
                  <TooltipBox
                    title={d.label}
                    lines={[
                      { label: "Estimate", value: formatters.percent(d.mean) },
                      { label: "95% interval", value: `${formatters.percent(d.low)} – ${formatters.percent(d.high)}` },
                      { label: "Resolved units", value: formatters.count(d.n) },
                    ]}
                  />
                );
              }}
            />
            <Bar dataKey="mean" fill="var(--viz-1)" radius={[0, 4, 4, 0]} isAnimationActive={false}>
              <ErrorBar dataKey="err" direction="x" width={6} stroke="var(--foreground-light)" strokeWidth={1.5} />
            </Bar>
          </BarChart>
        </ResponsiveContainer>
      </div>
    </figure>
  );
}

export interface StepSeries {
  key: string;
  label: string;
  /** Step points (t, y) with an optional interval; y holds until the next t. */
  points: { t: number; y: number; low?: number | null; high?: number | null }[];
}

/** Step curves (Kaplan–Meier survival or cumulative incidence) with a shaded 95% band. */
export function StepCurveChart({
  series,
  caption,
  xLabel,
  yFormat = "percent",
  yDomain = [0, 1],
}: {
  series: StepSeries[];
  caption: string;
  xLabel: string;
  yFormat?: ValueFormat;
  yDomain?: [number, number];
}) {
  // One row per time with every series carried forward, so the tooltip reads all series at a time.
  const times = [...new Set(series.flatMap((s) => s.points.map((p) => p.t)))].sort((a, b) => a - b);
  const data = times.map((t) => {
    const row: Record<string, number | [number, number] | null> = { t };
    for (const s of series) {
      let last: StepSeries["points"][number] | undefined;
      for (const p of s.points) {
        if (p.t <= t) last = p;
        else break;
      }
      row[s.key] = last ? last.y : null;
      row[`${s.key}_band`] = last && last.low != null && last.high != null ? [last.low, last.high] : null;
    }
    return row;
  });
  const showLegend = series.length > 1;
  return (
    <figure className="space-y-2">
      <figcaption className="text-xs text-foreground-lighter">{caption}</figcaption>
      <div className="h-72">
        <ResponsiveContainer>
          <ComposedChart data={data} margin={{ top: 8, right: 24, bottom: 20, left: 8 }}>
            <CartesianGrid stroke="var(--border-muted)" vertical={false} />
            <XAxis
              type="number"
              dataKey="t"
              domain={[0, "dataMax"]}
              tick={TICK}
              stroke="var(--border)"
              tickLine={false}
              tickFormatter={axisFormatters.days}
              label={{ value: xLabel, position: "insideBottom", offset: -12, fill: "var(--foreground-lighter)", fontSize: 12 }}
            />
            <YAxis domain={yDomain} tickFormatter={axisFormatters[yFormat]} tick={TICK} stroke="var(--border)" tickLine={false} width={48} />
            <Tooltip
              content={({ active, payload, label }) => {
                if (!active || !payload?.length) return null;
                const row = payload[0]?.payload as Record<string, unknown>;
                return (
                  <TooltipBox
                    title={`Day ${formatters.days(Number(label)).replace(" d", "")}`}
                    lines={series.flatMap((s, i) => {
                      const y = row[s.key];
                      if (typeof y !== "number") return [];
                      const band = row[`${s.key}_band`] as [number, number] | null;
                      const value = band
                        ? `${formatters[yFormat](y)} (${formatters[yFormat](band[0])}–${formatters[yFormat](band[1])})`
                        : formatters[yFormat](y);
                      return [{ label: s.label, value, color: SERIES[i % SERIES.length] }];
                    })}
                  />
                );
              }}
            />
            {showLegend ? <Legend verticalAlign="top" height={28} iconType="plainline" wrapperStyle={{ fontSize: 12, color: "var(--foreground-light)" }} /> : null}
            {series.map((s, i) => (
              <Area
                key={`${s.key}_band`}
                dataKey={`${s.key}_band`}
                type="stepAfter"
                stroke="none"
                fill={SERIES[i % SERIES.length]}
                fillOpacity={0.1}
                legendType="none"
                isAnimationActive={false}
                connectNulls
                activeDot={false}
              />
            ))}
            {series.map((s, i) => (
              <Line
                key={s.key}
                dataKey={s.key}
                name={s.label}
                type="stepAfter"
                stroke={SERIES[i % SERIES.length]}
                strokeWidth={2}
                dot={false}
                activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--background)" }}
                isAnimationActive={false}
                connectNulls
              />
            ))}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </figure>
  );
}

/** Simulated distribution: adjacent bins with a 2px gap; an optional reference line (e.g. break-even). */
export function HistogramChart({
  bins,
  format,
  caption,
  reference,
}: {
  bins: { from: number; to: number; count: number }[];
  format: ValueFormat;
  caption: string;
  reference?: { value: number; label: string };
}) {
  const total = bins.reduce((s, b) => s + b.count, 0) || 1;
  const data = bins.map((b) => ({ ...b, mid: (b.from + b.to) / 2, share: b.count / total }));
  const width = bins.length > 0 ? (bins[0]!.to - bins[0]!.from) : 1;
  return (
    <figure className="space-y-2">
      <figcaption className="text-xs text-foreground-lighter">{caption}</figcaption>
      <div className="h-56">
        <ResponsiveContainer>
          <BarChart data={data} margin={{ top: 8, right: 16, bottom: 4, left: 8 }} barCategoryGap={2}>
            <CartesianGrid stroke="var(--border-muted)" vertical={false} />
            <XAxis
              type="number"
              dataKey="mid"
              domain={[(bins[0]?.from ?? 0), (bins.at(-1)?.to ?? 1)]}
              tickFormatter={axisFormatters[format]}
              tick={TICK}
              stroke="var(--border)"
              tickLine={false}
              padding={{ left: width / 2, right: width / 2 }}
            />
            <YAxis tickFormatter={(v: number) => `${Math.round(v * 100)}%`} tick={TICK} stroke="var(--border)" tickLine={false} width={40} />
            <Tooltip
              cursor={{ fill: "var(--surface-200)" }}
              content={({ active, payload }) => {
                const d = active ? (payload?.[0]?.payload as (typeof data)[number] | undefined) : undefined;
                if (!d) return null;
                return (
                  <TooltipBox
                    title={`${formatters[format](d.from)} to ${formatters[format](d.to)}`}
                    lines={[
                      { label: "Iterations", value: formatters.count(d.count) },
                      { label: "Share", value: formatters.percent(d.share) },
                    ]}
                  />
                );
              }}
            />
            {reference ? (
              <ReferenceLine
                x={reference.value}
                stroke="var(--foreground-light)"
                strokeDasharray="4 3"
                label={{ value: reference.label, position: "insideTopRight", fill: "var(--foreground-light)", fontSize: 12 }}
              />
            ) : null}
            <Bar dataKey="share" fill="var(--viz-1)" radius={[4, 4, 0, 0]} maxBarSize={24} isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </figure>
  );
}

/** Two measures in the same unit side by side per period (e.g. collected vs costs). */
export function PairedColumnsChart({
  rows,
  series,
  format,
  caption,
}: {
  rows: { label: string; values: [number, number] }[];
  series: [string, string];
  format: ValueFormat;
  caption: string;
}) {
  const data = rows.map((r) => ({ label: r.label, a: r.values[0], b: r.values[1] }));
  return (
    <figure className="space-y-2">
      <figcaption className="text-xs text-foreground-lighter">{caption}</figcaption>
      <div className="h-64">
        <ResponsiveContainer>
          <BarChart data={data} margin={{ top: 8, right: 16, bottom: 4, left: 8 }} barGap={2} barCategoryGap="25%">
            <CartesianGrid stroke="var(--border-muted)" vertical={false} />
            <XAxis dataKey="label" tick={TICK} stroke="var(--border)" tickLine={false} />
            <YAxis tickFormatter={axisFormatters[format]} tick={TICK} stroke="var(--border)" tickLine={false} width={56} />
            <Tooltip
              cursor={{ fill: "var(--surface-200)" }}
              content={({ active, payload, label }) => {
                const d = active ? (payload?.[0]?.payload as (typeof data)[number] | undefined) : undefined;
                if (!d) return null;
                return (
                  <TooltipBox
                    title={String(label)}
                    lines={[
                      { label: series[0], value: formatters[format](d.a), color: SERIES[0] },
                      { label: series[1], value: formatters[format](d.b), color: SERIES[1] },
                    ]}
                  />
                );
              }}
            />
            <Legend verticalAlign="top" height={28} iconType="square" wrapperStyle={{ fontSize: 12, color: "var(--foreground-light)" }} />
            <Bar dataKey="a" name={series[0]} fill={SERIES[0]} radius={[4, 4, 0, 0]} maxBarSize={24} isAnimationActive={false} />
            <Bar dataKey="b" name={series[1]} fill={SERIES[1]} radius={[4, 4, 0, 0]} maxBarSize={24} isAnimationActive={false} />
          </BarChart>
        </ResponsiveContainer>
      </div>
    </figure>
  );
}
