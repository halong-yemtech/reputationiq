"use client";

import { useSyncExternalStore } from "react";

const FORMAT = new Intl.DateTimeFormat("en-AU", {
  day: "2-digit",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hour12: false,
});

/** One shared 15-second clock for every timestamp on the page. */
let clockNow = 0;
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;

function subscribeToClock(callback: () => void) {
  listeners.add(callback);
  if (!timer) {
    clockNow = Date.now();
    timer = setInterval(() => {
      clockNow = Date.now();
      for (const listener of listeners) listener();
    }, 15_000);
  }
  return () => {
    listeners.delete(callback);
    if (listeners.size === 0 && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}
const getClock = () => clockNow;
const getServerClock = () => 0;

export function relativeTime(iso: string, nowMs: number): string {
  const diff = Math.round((nowMs - new Date(iso).getTime()) / 1000);
  const abs = Math.abs(diff);
  const suffix = diff >= 0 ? "ago" : "from now";
  if (abs < 5) return "just now";
  if (abs < 60) return `${abs}s ${suffix}`;
  if (abs < 3600) return `${Math.floor(abs / 60)}m ${suffix}`;
  if (abs < 86_400) return `${Math.floor(abs / 3600)}h ${suffix}`;
  return `${Math.floor(abs / 86_400)}d ${suffix}`;
}

/** Local absolute time in a tooltip, relative time as text; re-renders every 15 s. */
export function DateTime({ value, relative = true }: { value: string | null; relative?: boolean }) {
  const now = useSyncExternalStore(subscribeToClock, getClock, getServerClock);
  if (!value) return <span className="text-muted-foreground">—</span>;
  const date = new Date(value);
  const absolute = FORMAT.format(date);
  // Before hydration (clock 0) render the absolute time so server and client markup match.
  const label = relative && now !== 0 ? relativeTime(value, now) : absolute;
  return (
    <time dateTime={date.toISOString()} title={absolute} className="tabular-nums whitespace-nowrap">
      {label}
    </time>
  );
}
