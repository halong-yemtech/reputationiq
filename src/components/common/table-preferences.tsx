"use client";

import { Columns3Icon, Rows3Icon } from "lucide-react";
import { createContext, useContext, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { tablePreferenceCookie, type TablePreferenceValue } from "@/lib/table-preferences";
import { cn } from "@/lib/utils";

/*
 * Per-person table preferences: which columns show and how dense the rows
 * are. Kept in a cookie (`riq.table.<id>`) so the server renders the table
 * with them applied, with no flash of the defaults. Cells carry
 * `data-col="<key>"`; hidden columns are hidden with CSS, so the table itself
 * stays a server component.
 */

export interface TableColumnOption {
  key: string;
  label: string;
}

const Context = createContext<{
  id: string;
  columns: TableColumnOption[];
  value: TablePreferenceValue;
  set: (next: TablePreferenceValue) => void;
} | null>(null);

export function TablePreferences({
  id,
  columns,
  initial,
  className,
  children,
}: {
  id: string;
  /** Columns a person may hide (the record's own column is never listed). */
  columns: TableColumnOption[];
  initial: TablePreferenceValue;
  className?: string;
  children: ReactNode;
}) {
  const [value, setValue] = useState(initial);
  const keys = new Set(columns.map((c) => c.key));
  const hidden = value.hidden.filter((k) => keys.has(k));
  const set = (next: TablePreferenceValue) => {
    setValue(next);
    document.cookie = `${tablePreferenceCookie(id)}=${encodeURIComponent(JSON.stringify(next))}; path=/; max-age=31536000; samesite=lax`;
  };
  return (
    <Context value={{ id, columns, value, set }}>
      {hidden.length > 0 ? (
        <style>{hidden.map((k) => `[data-table="${id}"] [data-col="${k}"]{display:none}`).join("")}</style>
      ) : null}
      <div data-table={id} data-density={value.density} className={cn("contents", className)}>
        {children}
      </div>
    </Context>
  );
}

/** The Columns and Density menu, for a table's footer or toolbar. */
export function TablePreferencesMenu() {
  const context = useContext(Context);
  if (!context) return null;
  const { columns, value, set } = context;
  const shown = columns.length - value.hidden.filter((k) => columns.some((c) => c.key === k)).length;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" className="h-7 gap-1.5 px-2 text-xs">
          <Columns3Icon className="size-3.5" aria-hidden />
          Columns
          <span className="rounded bg-surface-200 px-1 text-[10px] font-medium text-foreground-light tabular-nums">
            {shown}/{columns.length}
          </span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="top" className="w-56">
        <DropdownMenuLabel className="text-xs text-foreground-lighter">Show columns</DropdownMenuLabel>
        {columns.map((c) => {
          const visible = !value.hidden.includes(c.key);
          return (
            <DropdownMenuCheckboxItem
              key={c.key}
              checked={visible}
              onSelect={(e) => e.preventDefault()}
              onCheckedChange={(on) =>
                set({ ...value, hidden: on ? value.hidden.filter((k) => k !== c.key) : [...value.hidden, c.key] })
              }
            >
              {c.label}
            </DropdownMenuCheckboxItem>
          );
        })}
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="flex items-center gap-1.5 text-xs text-foreground-lighter">
          <Rows3Icon className="size-3.5" aria-hidden /> Row density
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup value={value.density} onValueChange={(d) => set({ ...value, density: d === "compact" ? "compact" : "comfortable" })}>
          <DropdownMenuRadioItem value="comfortable" onSelect={(e) => e.preventDefault()}>
            Comfortable
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="compact" onSelect={(e) => e.preventDefault()}>
            Compact
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        {value.hidden.length > 0 || value.density !== "comfortable" ? (
          <>
            <DropdownMenuSeparator />
            <button
              type="button"
              className="w-full rounded-sm px-2 py-1.5 text-left text-xs text-brand-link hover:bg-surface-200"
              onClick={() => set({ hidden: [], density: "comfortable" })}
            >
              Reset to default
            </button>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
