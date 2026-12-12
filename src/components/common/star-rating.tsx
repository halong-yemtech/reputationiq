import { StarIcon } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Yellow stars with the number beside them (never the stars alone). Partial
 * stars are filled to the exact fraction.
 */
export function StarRating({
  value,
  max = 5,
  count,
  size = "sm",
  showValue = true,
  precision = 1,
  label: labelOverride,
  className,
}: {
  value: number | null | undefined;
  max?: number;
  count?: number | null;
  size?: "xs" | "sm" | "md";
  showValue?: boolean;
  /** Decimal places of the number shown (0 for a single review's whole-star rating). */
  precision?: number;
  /** Accessible label, when the default wording does not fit. */
  label?: string;
  className?: string;
}) {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return <span className={cn("text-foreground-lighter", className)}>No rating</span>;
  }
  const clamped = Math.max(0, Math.min(max, value));
  const px = size === "xs" ? "size-3" : size === "md" ? "size-4.5" : "size-3.5";
  const label =
    labelOverride ??
    `Rated ${clamped.toFixed(precision)} out of ${max}${count !== undefined && count !== null ? `, ${count.toLocaleString("en-AU")} reviews` : ""}`;
  return (
    <span className={cn("inline-flex items-center gap-1.5", className)} title={label}>
      <span className="inline-flex items-center gap-px" role="img" aria-label={label}>
        {Array.from({ length: max }, (_, i) => {
          const fill = Math.max(0, Math.min(1, clamped - i));
          return (
            <span key={i} className={cn("relative inline-block", px)}>
              <StarIcon className={cn("absolute inset-0 fill-rating-empty text-rating-empty", px)} strokeWidth={1.5} aria-hidden />
              {fill > 0 ? (
                <span className="absolute inset-0 overflow-hidden" style={{ width: `${fill * 100}%` }}>
                  <StarIcon className={cn("fill-rating text-rating", px)} strokeWidth={1.5} aria-hidden />
                </span>
              ) : null}
            </span>
          );
        })}
      </span>
      {showValue ? (
        <span aria-hidden className="text-[13px] font-medium text-foreground tabular-nums">
          {clamped.toFixed(precision)}
          {count !== undefined && count !== null ? (
            <span className="font-normal text-foreground-lighter"> ({count.toLocaleString("en-AU")})</span>
          ) : null}
        </span>
      ) : null}
    </span>
  );
}
