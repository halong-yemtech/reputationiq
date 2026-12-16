/**
 * Warm-up schedule for a real sending identity: emails a day allowed on day N,
 * counted from the first day it sent. Mirrors private.warmup_cap_for_day
 * (20261216000200_email_deliverability.sql); after the last step the
 * identity's own daily limit applies. Simulated identities are not warmed up.
 */
export const WARMUP_SCHEDULE: readonly { fromDay: number; toDay: number; cap: number }[] = [
  { fromDay: 1, toDay: 3, cap: 20 },
  { fromDay: 4, toDay: 7, cap: 40 },
  { fromDay: 8, toDay: 14, cap: 75 },
  { fromDay: 15, toDay: 21, cap: 125 },
  { fromDay: 22, toDay: 28, cap: 200 },
  { fromDay: 29, toDay: 42, cap: 350 },
];

export const WARMUP_DAYS = WARMUP_SCHEDULE[WARMUP_SCHEDULE.length - 1]!.toDay;

/** The warm-up cap for day N, or null once warm-up is over. */
export function warmupCapForDay(day: number): number | null {
  return WARMUP_SCHEDULE.find((s) => day <= s.toDay)?.cap ?? null;
}
