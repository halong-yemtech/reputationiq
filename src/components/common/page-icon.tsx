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
          ? "flex size-10 shrink-0 items-center justify-center rounded-lg bg-brand/8 ring-1 ring-brand/10 ring-inset"
          : "flex size-11 shrink-0 items-center justify-center rounded-lg bg-brand/8 ring-1 ring-brand/10 ring-inset"
      }
    >
      <Icon className="size-5 text-brand-link" />
    </span>
  );
}
