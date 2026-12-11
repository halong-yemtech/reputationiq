import Link from "next/link";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** A row of links that switch one view parameter (period, metric, segment). */
export function OptionLinks<T extends string | number>({
  label,
  options,
  current,
  href,
}: {
  label: string;
  options: readonly { value: T; label: string }[];
  current: T;
  href: (value: T) => string;
}) {
  return (
    <nav aria-label={label} className="flex flex-wrap items-center gap-1">
      <span className="mr-1 text-xs text-foreground-lighter">{label}</span>
      {options.map((o) => (
        <Link
          key={String(o.value)}
          href={href(o.value)}
          aria-current={o.value === current ? "page" : undefined}
          className={cn(
            "rounded-md px-3 py-1.5 text-sm",
            o.value === current ? "bg-surface-200 text-foreground" : "text-foreground-light hover:bg-surface-100",
          )}
        >
          {o.label}
        </Link>
      ))}
    </nav>
  );
}

/** A headline number with its label and an optional link to the page behind it. */
export function StatTile({ label, value, detail, href }: { label: string; value: ReactNode; detail?: ReactNode; href?: string }) {
  const body = (
    <>
      <div className="text-xs text-foreground-lighter">{label}</div>
      <div className="mt-1 text-2xl tabular-nums text-foreground">{value}</div>
      {detail ? <div className="mt-0.5 text-xs text-foreground-light">{detail}</div> : null}
    </>
  );
  const className = "block rounded-md border bg-surface-100 p-4";
  return href ? (
    <Link href={href} className={cn(className, "hover:border-border-strong")}>
      {body}
    </Link>
  ) : (
    <div className={className}>{body}</div>
  );
}

export function StatGrid({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-4">{children}</div>;
}

/** Shown wherever a model output appears (§9.5). */
export function EstimateNotice({ children }: { children?: ReactNode }) {
  return (
    <p className="rounded-md border border-border-strong bg-surface-100 px-3 py-2 text-sm text-foreground-light">
      <span className="font-medium text-foreground">Estimate, not a guarantee.</span>{" "}
      {children ?? "Results come from a statistical model of past outcomes and carry the uncertainty shown."}
    </p>
  );
}
