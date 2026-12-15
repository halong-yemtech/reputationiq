import { CheckIcon, MinusIcon, XIcon, type LucideIcon } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import type { WebsiteCheck } from "@/lib/data/queries";
import { cn } from "@/lib/utils";

/*
 * Whether a business's website works, as two small round badges: does the
 * domain exist, and does the site respond. Each badge has its own icon (tick,
 * cross or dash) as well as a colour, a short label follows them, and the
 * tooltip spells out both checks. Websites are never visited in simulation
 * mode: real records show "Not checked" and test records carry a stand-in
 * result that says it is simulated.
 */

type Mark = "ok" | "warn" | "bad" | "none";

const MARKS: Record<Mark, { icon: LucideIcon; className: string }> = {
  ok: { icon: CheckIcon, className: "bg-success/15 text-success ring-success/35" },
  warn: { icon: XIcon, className: "bg-warning/15 text-warning ring-warning/40" },
  bad: { icon: XIcon, className: "bg-destructive/12 text-destructive ring-destructive/35" },
  none: { icon: MinusIcon, className: "bg-surface-200 text-foreground-lighter ring-border-strong" },
};

export interface WebsiteCheckView {
  domain: { mark: Mark; label: string };
  site: { mark: Mark; label: string };
  /** The short label shown after the badges. */
  summary: string;
  tone: "ok" | "warn" | "bad" | "none";
}

export function websiteCheckView(check: WebsiteCheck | null | undefined): WebsiteCheckView {
  if (!check || check.domain_status === "unknown") {
    return {
      domain: { mark: "none", label: "Domain not checked" },
      site: { mark: "none", label: "Site not checked" },
      summary: "Not checked",
      tone: "none",
    };
  }
  if (check.domain_status === "not_found") {
    return {
      domain: { mark: "bad", label: "Domain not found" },
      site: { mark: "bad", label: "Site inactive" },
      summary: "Domain not found",
      tone: "bad",
    };
  }
  const active = check.site_status === "active";
  const unknownSite = check.site_status === "unknown";
  return {
    domain: { mark: "ok", label: "Domain exists" },
    site: unknownSite
      ? { mark: "none", label: "Site not checked" }
      : active
        ? { mark: "ok", label: "Site active" }
        : { mark: "warn", label: `Site inactive${check.http_status ? ` (HTTP ${check.http_status})` : ""}` },
    summary: unknownSite ? "Domain exists" : active ? "Site active" : "Site inactive",
    tone: unknownSite ? "none" : active ? "ok" : "warn",
  };
}

function Dot({ mark, label, size }: { mark: Mark; label: string; size: "sm" | "md" }) {
  const { icon: Icon, className } = MARKS[mark];
  return (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center rounded-full ring-1 ring-inset",
        size === "sm" ? "size-4" : "size-[18px]",
        className,
      )}
    >
      <Icon className={size === "sm" ? "size-2.5" : "size-3"} strokeWidth={3} aria-hidden />
      <span className="sr-only">{label}. </span>
    </span>
  );
}

const SUMMARY_TONE: Record<WebsiteCheckView["tone"], string> = {
  ok: "text-foreground-light",
  warn: "text-warning",
  bad: "text-destructive",
  none: "text-foreground-lighter",
};

/** The two badges and a short label, with the full result in a tooltip. */
export function WebsiteCheckBadges({
  check,
  size = "sm",
  showSummary = true,
  className,
}: {
  check: WebsiteCheck | null | undefined;
  size?: "sm" | "md";
  showSummary?: boolean;
  className?: string;
}) {
  const view = websiteCheckView(check);
  const checked = check?.checked_at ? new Date(check.checked_at) : null;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          tabIndex={0}
          className={cn(
            "inline-flex min-w-0 items-center gap-1 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring",
            className,
          )}
        >
          <span className="flex items-center -space-x-0.5">
            <Dot mark={view.domain.mark} label={view.domain.label} size={size} />
            <Dot mark={view.site.mark} label={view.site.label} size={size} />
          </span>
          {showSummary ? (
            <span className={cn("truncate text-[11px] font-medium", SUMMARY_TONE[view.tone])} aria-hidden>
              {view.summary}
            </span>
          ) : null}
          {check?.simulated ? <span className="sr-only">Simulated result for a test record.</span> : null}
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" className="w-60 flex-col items-stretch gap-0 p-3">
        <ul className="space-y-1.5">
          <TipLine mark={view.domain.mark} label={view.domain.label} />
          <TipLine mark={view.site.mark} label={view.site.label} />
        </ul>
        {check?.detail ? <p className="mt-2 text-[11px] text-foreground-light">{check.detail}</p> : null}
        <p className="mt-1.5 text-[10px] text-foreground-lighter">
          {checked ? `Checked ${checked.toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric" })}` : "Never checked"}
          {check?.simulated ? " · simulated for a test record" : ""}
        </p>
      </TooltipContent>
    </Tooltip>
  );
}

function TipLine({ mark, label }: { mark: Mark; label: string }) {
  const { icon: Icon, className } = MARKS[mark];
  return (
    <li className="flex items-center gap-2 text-xs font-medium">
      <span className={cn("flex size-4 shrink-0 items-center justify-center rounded-full ring-1 ring-inset", className)}>
        <Icon className="size-2.5" strokeWidth={3} aria-hidden />
      </span>
      {label}
    </li>
  );
}
