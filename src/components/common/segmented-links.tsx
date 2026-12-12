import Link from "next/link";
import { cn } from "@/lib/utils";

/** A small set of mutually exclusive views (e.g. 7 / 30 / 90 days), each a link so it can be shared. */
export function SegmentedLinks({
  options,
  value,
  label,
}: {
  options: readonly { value: string; label: string; href: string }[];
  value: string;
  label: string;
}) {
  return (
    <nav aria-label={label} className="inline-flex rounded-lg border bg-surface-100 p-0.5">
      {options.map((o) => {
        const active = o.value === value;
        return (
          <Link
            key={o.value}
            href={o.href}
            scroll={false}
            aria-current={active ? "page" : undefined}
            className={cn(
              "rounded-md px-3 py-1 text-[13px] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
              active ? "bg-card text-foreground shadow-card" : "text-foreground-lighter hover:text-foreground",
            )}
          >
            {o.label}
          </Link>
        );
      })}
    </nav>
  );
}
