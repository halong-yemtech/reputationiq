"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { activeItem, NAVIGATION } from "@/components/app-shell/navigation";

/** The current page's navigation icon, so every page header matches the sidebar. */
export function PageIcon({ size = "md" }: { size?: "sm" | "md" }) {
  const pathname = usePathname();
  const search = useSearchParams();
  const current = activeItem(NAVIGATION, pathname, search.toString());
  if (!current) return null;
  const Icon = current.item.icon;
  return (
    <span
      aria-hidden
      className={
        size === "sm"
          ? "flex size-9 shrink-0 items-center justify-center rounded-xl border border-border bg-card shadow-card"
          : "flex size-11 shrink-0 items-center justify-center rounded-xl border border-border bg-card shadow-card"
      }
    >
      <Icon className={size === "sm" ? "size-4.5 text-brand" : "size-5 text-brand"} />
    </span>
  );
}
