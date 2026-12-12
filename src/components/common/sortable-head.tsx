"use client";

import { ArrowDownIcon, ArrowUpIcon, ChevronsUpDownIcon } from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import type { ReactNode } from "react";
import { TableHead } from "@/components/ui/table";
import { PAGING_PARAMS } from "@/lib/paging";
import { cn } from "@/lib/utils";

type Dir = "asc" | "desc";

/**
 * Column header that sorts a server-paged list through the URL (`sort` and
 * `dir`), so the database does the ordering over every matching row, not
 * just the page on screen. Changing the order starts again at page one.
 *
 * Give `sort` for lists with several orders; leave it out on a list that has
 * one order and only flips its direction (newest or oldest first).
 */
export function SortableHead({
  children,
  sort,
  defaultSort,
  firstDir = "desc",
  toggle = true,
  align = "left",
  className,
  extra,
  col,
}: {
  children: ReactNode;
  /** Column key for TablePreferences (`data-col`), when the column can be hidden. */
  col?: string;
  /** Controls after the column name in the same cell, such as a search box or a filter menu. */
  extra?: ReactNode;
  /** The `sort` value for this column; omit when the list has one order. */
  sort?: string;
  /** The list's order when the URL has no `sort`. */
  defaultSort?: string;
  /** Direction when this column is first chosen (names A–Z, times newest first). */
  firstDir?: Dir;
  /** False when each order has one fixed direction: choosing the active column again does nothing. */
  toggle?: boolean;
  align?: "left" | "right";
  className?: string;
}) {
  const pathname = usePathname();
  const params = useSearchParams();
  const activeSort = params.get("sort") ?? defaultSort;
  const active = sort === undefined || sort === activeSort;
  const urlDir = params.get("dir");
  const dir: Dir = urlDir === "asc" || urlDir === "desc" ? urlDir : firstDir;
  const nextDir: Dir = active && toggle ? (dir === "asc" ? "desc" : "asc") : firstDir;

  const next = new URLSearchParams(params.toString());
  for (const p of PAGING_PARAMS) next.delete(p);
  if (sort !== undefined) {
    if (sort === defaultSort) next.delete("sort");
    else next.set("sort", sort);
  }
  if (nextDir === firstDir) next.delete("dir");
  else next.set("dir", nextDir);
  const qs = next.toString();

  const Icon = !active ? ChevronsUpDownIcon : dir === "asc" ? ArrowUpIcon : ArrowDownIcon;
  const description = active
    ? `Sorted ${dir === "asc" ? "ascending" : "descending"}${toggle ? `; select to sort ${nextDir === "asc" ? "ascending" : "descending"}` : ""}`
    : `Select to sort by this column`;

  if (active && !toggle) {
    return (
      <TableHead data-col={col} aria-sort={dir === "asc" ? "ascending" : "descending"} className={cn(align === "right" && "text-right", className)}>
        <WithExtra extra={extra}>
          <span className={cn("inline-flex items-center gap-1 text-foreground", align === "right" && "flex-row-reverse")} title={description}>
            {children}
            <Icon className="size-3.5 shrink-0" aria-hidden />
          </span>
        </WithExtra>
      </TableHead>
    );
  }

  return (
    <TableHead
      data-col={col}
      aria-sort={active ? (dir === "asc" ? "ascending" : "descending") : "none"}
      className={cn(align === "right" && "text-right", className)}
    >
      <WithExtra extra={extra}>
      <Link
        href={qs ? `${pathname}?${qs}` : pathname}
        scroll={false}
        replace
        title={description}
        className={cn(
          "-mx-1.5 inline-flex items-center gap-1 rounded px-1.5 py-1 hover:bg-surface-200 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
          active && "text-foreground",
          align === "right" && "flex-row-reverse",
        )}
      >
        {children}
        <Icon className={cn("size-3.5 shrink-0", !active && "opacity-50")} aria-hidden />
        <span className="sr-only">{description}</span>
      </Link>
      </WithExtra>
    </TableHead>
  );
}

function WithExtra({ extra, children }: { extra?: ReactNode; children: ReactNode }) {
  if (!extra) return children;
  return (
    <div className="flex items-center gap-2">
      <span className="shrink-0">{children}</span>
      {extra}
    </div>
  );
}
