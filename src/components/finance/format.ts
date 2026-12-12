import { formatAudCents, formatAudMicros } from "@/lib/money";

/*
 * Display helpers shared by the finance pages (server) and finance charts
 * (client). Plain module: no "use client", no server-only imports.
 */

/** Customer money is integer cents; operational costs are integer AUD micro-dollars. */
export type MoneyUnit = "aud_cents" | "aud_micros";

const PER_DOLLAR: Record<MoneyUnit, number> = { aud_cents: 100, aud_micros: 1_000_000 };

/** Exact amount (integer formatting, never float arithmetic on money). */
export function formatMoney(unit: MoneyUnit, value: number): string {
  const v = Math.round(value);
  return unit === "aud_cents" ? formatAudCents(v) : formatAudMicros(v);
}

/** Short axis label ($12K, $340, $0.05). Display only: the exact values are in each chart's table. */
export function moneyAxisLabel(unit: MoneyUnit, value: number): string {
  const d = value / PER_DOLLAR[unit];
  const abs = Math.abs(d);
  if (abs === 0) return "$0";
  if (abs >= 1_000_000) return `$${(d / 1_000_000).toFixed(1)}M`;
  if (abs >= 1_000) return `$${Math.round(d / 1000)}K`;
  if (abs >= 10) return `$${Math.round(d)}`;
  if (abs >= 1) return `$${d.toFixed(1)}`;
  if (abs >= 0.01) return `$${d.toFixed(2)}`;
  return `$${d.toFixed(4)}`;
}

const isoDay = (iso: string) => new Date(`${(iso.length === 7 ? `${iso}-01` : iso).slice(0, 10)}T00:00:00Z`);

/** "12 Dec 2026" for a date-only ISO string (no time zone shift). */
export function formatIsoDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = isoDay(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}

/** "12 Dec" (axis label for a day). */
export function formatShortDay(iso: string): string {
  const d = isoDay(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-AU", { day: "numeric", month: "short", timeZone: "UTC" });
}

/** "Dec 2026" for a month (first-of-month ISO date or YYYY-MM). */
export function formatMonth(iso: string): string {
  const d = isoDay(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-AU", { month: "short", year: "numeric", timeZone: "UTC" });
}

/** "Dec 26" (axis label for a month). */
export function formatShortMonth(iso: string): string {
  const d = isoDay(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-AU", { month: "short", year: "2-digit", timeZone: "UTC" });
}
