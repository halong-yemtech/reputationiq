import type { LucideIcon } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

/** full: on record; partial: some of it (a sample of reviews); missing: none; unknown: the person may not see it. */
export type EnrichmentLevel = "full" | "partial" | "missing" | "unknown";

export interface EnrichmentItem {
  key: string;
  label: string;
  icon: LucideIcon;
  level: EnrichmentLevel;
  /** What is on record, in a few words. */
  detail: string;
}

// Shape as well as colour, kept light so a row of them is secondary to the name:
// brand-tinted with a brand icon when found, half-tint when partial, dashed outline when missing, dotted when hidden.
const TILE: Record<EnrichmentLevel, string> = {
  full: "border-brand-link/25 bg-brand-link/10 text-brand-link",
  partial: "border-brand-link/20 bg-[linear-gradient(135deg,color-mix(in_srgb,var(--brand-link)_12%,transparent)_50%,transparent_50%)] text-brand-link",
  missing: "border-dashed border-border-strong text-foreground-muted",
  unknown: "border-dotted border-border-strong text-foreground-muted/70",
};

/**
 * A row of tiles showing which data a record has (listing, ABN, email,
 * website, reviews). Hover or focus lists each one; screen readers get the
 * same list as text.
 */
export function EnrichmentBadges({ items }: { items: EnrichmentItem[] }) {
  const found = items.filter((i) => i.level === "full" || i.level === "partial").length;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          tabIndex={0}
          className="inline-flex items-center gap-1 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <span className="sr-only">
            {found} of {items.length} found. {items.map((i) => `${i.label}: ${i.detail}.`).join(" ")}
          </span>
          {items.map((i) => {
            const Icon = i.icon;
            return (
              <span key={i.key} aria-hidden className={cn("flex size-6 items-center justify-center rounded-md border", TILE[i.level])}>
                <Icon className="size-3.5" />
              </span>
            );
          })}
        </span>
      </TooltipTrigger>
      <TooltipContent side="bottom" align="start" className="block max-w-sm">
        <p className="mb-1 font-medium">
          {found} of {items.length} found
        </p>
        <ul className="space-y-0.5">
          {items.map((i) => (
            <li key={i.key} className="flex gap-2">
              <span className="w-14 shrink-0 text-foreground-lighter">{i.label}</span>
              <span>{i.detail}</span>
            </li>
          ))}
        </ul>
      </TooltipContent>
    </Tooltip>
  );
}
