import { SERIES_COLORS } from "@/lib/chart-colors";

/**
 * Expected count at each funnel stage as horizontal bars, with the exact
 * expected value (one decimal, so small expectations are not rounded to zero)
 * and the rate that produced it. One series, so no legend.
 */
export function ForecastFunnel({
  steps,
}: {
  steps: readonly { key: string; label: string; value: number; rate?: string | null }[];
}) {
  const max = Math.max(0, ...steps.map((s) => s.value));
  if (steps.length === 0 || max === 0) {
    return <p className="px-2 py-8 text-center text-sm text-foreground-lighter">Nothing expected at these rates.</p>;
  }
  const fill = SERIES_COLORS[0];
  return (
    <ul className="space-y-2.5 px-2">
      {steps.map((s) => {
        const value = s.value.toLocaleString("en-AU", { maximumFractionDigits: 1 });
        return (
          <li key={s.key} className="group/bar" title={`${s.label}: ${value}`}>
            <div className="mb-1 flex items-baseline justify-between gap-3 text-[13px]">
              <span className="truncate text-foreground-light">{s.label}</span>
              <span className="shrink-0 font-medium text-foreground tabular-nums">
                {value}
                {s.rate ? <span className="ml-1.5 font-normal text-foreground-lighter">at {s.rate}</span> : null}
              </span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-surface-200">
              <div
                className="h-full rounded-full group-hover/bar:opacity-85"
                style={{ width: `${Math.max(1, (s.value / max) * 100)}%`, background: fill }}
              />
            </div>
          </li>
        );
      })}
    </ul>
  );
}
