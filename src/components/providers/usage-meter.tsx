/** A used-of-limit meter. The numbers are always shown as text; the bar only reinforces them. */
export function UsageMeter({ label, used, limit, format }: { label: string; used: number; limit: number; format: (n: number) => string }) {
  const share = limit > 0 ? Math.min(used / limit, 1) : 0;
  const level = share >= 0.9 ? "bg-destructive" : share >= 0.75 ? "bg-warning" : "bg-success";
  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between gap-2 text-xs">
        <span className="text-foreground-light">{label}</span>
        <span className="tabular-nums">
          {format(used)} of {format(limit)}
          {share >= 0.9 ? <span className="text-destructive"> · near limit</span> : null}
        </span>
      </div>
      <div
        className="h-1.5 overflow-hidden rounded-full bg-surface-300"
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={limit}
        aria-valuenow={Math.min(used, limit)}
      >
        <div className={`h-full ${level}`} style={{ width: `${Math.round(share * 100)}%` }} />
      </div>
    </div>
  );
}
