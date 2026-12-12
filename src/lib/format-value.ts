import { formatAudCents, formatAudMicros } from "@/lib/money";

/**
 * How a table column's raw values read. Money stays integer (cents for
 * customer money, micro-dollars for operational costs); only display rounds.
 */
export type ValueFormat = "number" | "count" | "aud_cents" | "aud_micros" | "percent" | "bps" | "duration_ms" | "date" | "text";

/** Formats whose values can be added up meaningfully. */
export const SUMMABLE: ReadonlySet<ValueFormat> = new Set(["number", "count", "aud_cents", "aud_micros"]);
/** Formats with numeric values (descriptive statistics apply). */
export const NUMERIC: ReadonlySet<ValueFormat> = new Set(["number", "count", "aud_cents", "aud_micros", "percent", "bps", "duration_ms"]);

/** 850 ms, 4.2 s, 3.5 min, 2.1 h. */
export function formatDuration(ms: number): string {
  const abs = Math.abs(ms);
  if (abs < 1000) return `${Math.round(ms)} ms`;
  if (abs < 60_000) return `${(ms / 1000).toFixed(abs < 10_000 ? 1 : 0)} s`;
  if (abs < 3_600_000) return `${(ms / 60_000).toFixed(1)} min`;
  return `${(ms / 3_600_000).toFixed(1)} h`;
}

const dateOnly = /^\d{4}-\d{2}-\d{2}$/;

export function formatDateValue(iso: string): string {
  const d = new Date(dateOnly.test(iso) ? `${iso}T00:00:00Z` : iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-AU", {
    day: "numeric",
    month: "short",
    year: "numeric",
    ...(dateOnly.test(iso) ? { timeZone: "UTC" } : {}),
  });
}

/** For display. `percent` is a fraction (0.25 → 25%); `bps` is basis points (2500 → 25%). */
export function formatValue(format: ValueFormat, value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === "") return "—";
  if (format === "date") return typeof value === "string" ? formatDateValue(value) : String(value);
  if (format === "text") return String(value);
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n)) return String(value);
  switch (format) {
    case "aud_cents":
      return formatAudCents(Math.round(n));
    case "aud_micros":
      return formatAudMicros(Math.round(n));
    case "percent":
      return `${(n * 100).toFixed(Math.abs(n) < 0.1 ? 1 : 0)}%`;
    case "bps":
      return `${(n / 100).toFixed(n % 100 === 0 ? 0 : 2)}%`;
    case "duration_ms":
      return formatDuration(n);
    case "count":
      return Math.round(n).toLocaleString("en-AU");
    default:
      return n.toLocaleString("en-AU", { maximumFractionDigits: 2 });
  }
}

/** For CSV: plain numbers (dollars for money, no grouping), ISO dates kept as they are. */
export function csvValue(format: ValueFormat | undefined, value: string | number | null | undefined): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "number") {
    if (format === "aud_cents") return (value / 100).toFixed(2);
    if (format === "aud_micros") return (value / 1_000_000).toFixed(6);
    if (format === "bps") return (value / 100).toString();
    return String(value);
  }
  return value;
}

export interface Description {
  n: number;
  sum: number;
  mean: number;
  median: number;
  min: number;
  max: number;
  p25: number;
  p75: number;
  sd: number;
}

function quantile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) return Number.NaN;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

/** Descriptive statistics of a sample (sample standard deviation, n − 1). */
export function describe(values: readonly number[]): Description | null {
  const xs = values.filter((v) => Number.isFinite(v)).toSorted((a, b) => a - b);
  const n = xs.length;
  if (n === 0) return null;
  const sum = xs.reduce((a, b) => a + b, 0);
  const mean = sum / n;
  const variance = n > 1 ? xs.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1) : 0;
  return {
    n,
    sum,
    mean,
    median: quantile(xs, 0.5),
    min: xs[0]!,
    max: xs[n - 1]!,
    p25: quantile(xs, 0.25),
    p75: quantile(xs, 0.75),
    sd: Math.sqrt(variance),
  };
}
