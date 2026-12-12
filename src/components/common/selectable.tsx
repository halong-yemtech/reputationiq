"use client";

import { usePathname, useRouter } from "next/navigation";
import { createContext, useContext, useState, type ComponentProps, type MouseEvent, type ReactNode } from "react";
import { TableRow } from "@/components/ui/table";
import { cn } from "@/lib/utils";

/*
 * Rows and cards that are marked as selected when clicked anywhere, and open
 * their record only from the record's own area: the element marked
 * `data-open-record` (the business cell: avatar, name and address), not from
 * other columns. The record opens in the detail drawer (the @drawer slot
 * intercepts the link), so the list stays put. The name link remains the
 * keyboard and screen-reader way in.
 */

const SelectionContext = createContext<{ selected: string | null; select: (id: string) => void } | null>(null);

/** Remembers the last record opened from a list, so it stays marked after its drawer closes. */
export function SelectionScope({ children }: { children: ReactNode }) {
  const [selected, setSelected] = useState<string | null>(null);
  return <SelectionContext value={{ selected, select: setSelected }}>{children}</SelectionContext>;
}

/** Elements that do their own thing when clicked; a click on them never opens the record. */
const INTERACTIVE = "a, button, input, select, textarea, label, summary, [role='button'], [role='menuitem'], [role='checkbox'], [data-row-ignore]";

function useSelectable(id: string, href: string) {
  const context = useContext(SelectionContext);
  const pathname = usePathname();
  const router = useRouter();
  const selected = pathname === href || context?.selected === id;

  const onClick = (event: MouseEvent<HTMLElement>) => {
    const target = event.target as Element;
    // Clicks inside a popover or menu opened from the row arrive through React's tree, not the row's DOM.
    if (!event.currentTarget.contains(target)) return;
    context?.select(id);
    if (target.closest(INTERACTIVE)) return;
    if (!target.closest("[data-open-record]")) return;
    // Selecting text to copy it is not a click on the row.
    if (window.getSelection()?.toString()) return;
    if (event.metaKey || event.ctrlKey) {
      window.open(href, "_blank", "noopener");
      return;
    }
    router.push(href, { scroll: false });
  };
  return { selected, onClick };
}

/** A table row that shows a ring while selected and opens `href` from its `data-open-record` cell. */
export function SelectableRow({ id, href, className, ...props }: { id: string; href: string } & ComponentProps<"tr">) {
  const { selected, onClick } = useSelectable(id, href);
  return (
    <TableRow
      {...props}
      data-selected={selected ? "true" : undefined}
      onClick={onClick}
      className={cn("[&_[data-open-record]]:cursor-pointer", className)}
    />
  );
}

/** A card that shows a ring while selected and opens `href` from its `data-open-record` area. */
export function SelectableCard({ id, href, className, ...props }: { id: string; href: string } & ComponentProps<"article">) {
  const { selected, onClick } = useSelectable(id, href);
  return (
    <article
      {...props}
      data-selected={selected ? "true" : undefined}
      onClick={onClick}
      className={cn(
        "rounded-xl border bg-card shadow-card transition-[box-shadow,background-color] hover:bg-surface-100 [&_[data-open-record]]:cursor-pointer",
        "data-[selected=true]:bg-[color-mix(in_srgb,var(--brand)_9%,var(--card))] data-[selected=true]:ring-2 data-[selected=true]:ring-ring",
        className,
      )}
    />
  );
}
