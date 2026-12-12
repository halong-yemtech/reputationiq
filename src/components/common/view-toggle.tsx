"use client";

import { LayoutGridIcon, TableIcon } from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { cn } from "@/lib/utils";

const VIEWS = [
  { value: "table", label: "Table", icon: TableIcon },
  { value: "cards", label: "Cards", icon: LayoutGridIcon },
] as const;

/** Table or card view of the same list; the choice is in the URL (`view=cards`), filters and page kept. */
export function ViewToggle({ value }: { value: "table" | "cards" }) {
  const pathname = usePathname();
  const params = useSearchParams();
  const hrefFor = (view: string) => {
    const next = new URLSearchParams(params.toString());
    if (view === "table") next.delete("view");
    else next.set("view", view);
    const qs = next.toString();
    return qs ? `${pathname}?${qs}` : pathname;
  };
  return (
    <nav aria-label="View" className="inline-flex h-8 items-center rounded-lg border bg-surface-100 p-0.5">
      {VIEWS.map(({ value: view, label, icon: Icon }) => {
        const active = view === value;
        return (
          <Link
            key={view}
            href={hrefFor(view)}
            scroll={false}
            aria-current={active ? "page" : undefined}
            className={cn(
              "inline-flex h-full items-center gap-1.5 rounded-md px-2.5 text-[13px] font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
              active ? "bg-card text-foreground shadow-card" : "text-foreground-lighter hover:text-foreground",
            )}
          >
            <Icon className="size-3.5" aria-hidden />
            {label}
          </Link>
        );
      })}
    </nav>
  );
}
