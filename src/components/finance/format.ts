/*
 * Display helpers shared by the finance pages. Plain module: no "use client",
 * no server-only imports.
 */

const isoDay = (iso: string) => new Date(`${(iso.length === 7 ? `${iso}-01` : iso).slice(0, 10)}T00:00:00Z`);

/** "12 Dec 2026" for a date-only ISO string (no time zone shift). */
export function formatIsoDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = isoDay(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
}
