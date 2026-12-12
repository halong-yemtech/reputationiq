"use client";

import {
  ArrowDownIcon,
  ArrowUpDownIcon,
  ArrowUpIcon,
  ChartColumnBigIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  Columns3Icon,
  DownloadIcon,
  ListFilterIcon,
  SearchIcon,
  XIcon,
} from "lucide-react";
import { useDeferredValue, useMemo, useState, type ReactNode } from "react";
import { NameAvatar } from "@/components/common/name-avatar";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { csvValue, describe, formatValue, NUMERIC, SUMMABLE, type ValueFormat } from "@/lib/format-value";
import { cn } from "@/lib/utils";

export type { ValueFormat } from "@/lib/format-value";

export interface DataColumn {
  key: string;
  header: string;
  align?: "left" | "right" | "center";
  /** Defaults to true when the rows carry a sort value for this column. */
  sortable?: boolean;
  className?: string;
  /** Hide on narrow screens. */
  hideBelow?: "md" | "lg";
  /** Visually hide the header text (action columns); also left out of CSV and the column menu. */
  srOnlyHeader?: boolean;
  /** How this column's values (`sort`, or `export` when given) read in totals, analysis and CSV. */
  format?: ValueFormat;
  /** Totals row for the rows matching the filters. */
  summary?: "sum" | "avg" | "min" | "max" | "median";
  /** Start hidden; people can show it from the Columns menu. Hidden columns are still analysed. */
  hidden?: boolean;
  /** False for numbers that are not measures (ids, step numbers, HTTP status): no totals or statistics. */
  measure?: boolean;
  /**
   * Show an initials chip before the cell, named by the row's export or sort
   * value, as on All Businesses. On by default for business and client columns.
   */
  avatar?: boolean;
}

export interface DataRow {
  id: string;
  /** Rendered cells by column key (rendered on the server). */
  cells: Record<string, ReactNode>;
  /** Raw values by column key, used to sort, total, analyse and export. */
  sort?: Record<string, string | number | null | undefined>;
  /** Plain values for CSV export where the sort value isn't what people want to see (e.g. a name). */
  export?: Record<string, string | number | null | undefined>;
  /** Text the search box matches against. */
  search?: string;
  /** Values the facet filters match against, by facet key. */
  facets?: Record<string, string | null | undefined>;
}

export interface DataFacet {
  key: string;
  label: string;
  /** Shown on the filter button when nothing is selected, e.g. "Any status". */
  allLabel: string;
  options: readonly { value: string; label: string }[];
  /** The column whose heading carries this filter, as on All Businesses. Defaults to the column with the facet's key. */
  column?: string;
}

const PAGE_SIZES = [10, 25, 50, 100];
type SortState = { key: string; dir: "asc" | "desc" } | null;

/**
 * Searchable, sortable, filterable, paged table with totals, analysis and CSV
 * export, for lists that are loaded whole (bounded work queues of a few
 * hundred rows). Large lists page on the server instead (ListToolbar, Pager,
 * SortHeader and ListStatistics).
 */
export function DataTable({
  columns,
  rows,
  facets = [],
  searchPlaceholder = "Search",
  defaultSort,
  pageSize: initialPageSize = 25,
  empty,
  noun = "rows",
  actions,
  analysis = true,
  className,
}: {
  columns: DataColumn[];
  rows: DataRow[];
  facets?: DataFacet[];
  searchPlaceholder?: string | null;
  defaultSort?: { key: string; dir: "asc" | "desc" };
  pageSize?: number;
  empty?: ReactNode;
  noun?: string;
  actions?: ReactNode;
  /** Show the Analyse panel (distributions, descriptive statistics, group-by). */
  analysis?: boolean;
  className?: string;
}) {
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query);
  const [selected, setSelected] = useState<Record<string, string[]>>({});
  const [sort, setSort] = useState<SortState>(defaultSort ?? null);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(initialPageSize);
  const [hidden, setHidden] = useState<Set<string>>(() => new Set(columns.filter((c) => c.hidden).map((c) => c.key)));
  const [analysing, setAnalysing] = useState(false);

  const sortable = (c: DataColumn) => c.sortable ?? rows.some((r) => r.sort?.[c.key] !== undefined && r.sort?.[c.key] !== null);
  const visibleColumns = columns.filter((c) => !hidden.has(c.key));
  const q = deferredQuery.trim().toLowerCase();

  const matches = useMemo(() => {
    // Rows matching the search and every facet except `skip` (for faceted counts).
    return (r: DataRow, skip?: string) => {
      if (q && !(r.search ?? "").toLowerCase().includes(q)) return false;
      for (const [key, values] of Object.entries(selected)) {
        if (key === skip || values.length === 0) continue;
        if (!values.includes(r.facets?.[key] ?? "")) return false;
      }
      return true;
    };
  }, [q, selected]);

  const filtered = useMemo(() => {
    const out = rows.filter((r) => matches(r));
    if (!sort) return out;
    const dir = sort.dir === "asc" ? 1 : -1;
    return out.toSorted((a, b) => {
      const av = a.sort?.[sort.key];
      const bv = b.sort?.[sort.key];
      if (av === bv) return 0;
      if (av === null || av === undefined) return 1;
      if (bv === null || bv === undefined) return -1;
      if (typeof av === "number" && typeof bv === "number") return (av - bv) * dir;
      return String(av).localeCompare(String(bv), "en-AU", { numeric: true }) * dir;
    });
  }, [rows, matches, sort]);

  const facetCounts = useMemo(() => {
    const counts: Record<string, Map<string, number>> = {};
    for (const f of facets) {
      const m = new Map<string, number>();
      for (const r of rows) {
        if (!matches(r, f.key)) continue;
        const v = r.facets?.[f.key] ?? "";
        m.set(v, (m.get(v) ?? 0) + 1);
      }
      counts[f.key] = m;
    }
    return counts;
  }, [rows, facets, matches]);

  const pages = Math.max(1, Math.ceil(filtered.length / pageSize));
  const current = Math.min(page, pages);
  const visible = filtered.slice((current - 1) * pageSize, current * pageSize);
  const activeFacets = Object.values(selected).filter((v) => v.length > 0).length;
  const filtering = q !== "" || activeFacets > 0;
  const summaryColumns = visibleColumns.filter((c) => c.summary);

  const toggleSort = (c: DataColumn) => {
    setPage(1);
    const sample = rows.find((r) => r.sort?.[c.key] !== undefined && r.sort?.[c.key] !== null)?.sort?.[c.key];
    const first: "asc" | "desc" = typeof sample === "number" || c.format === "date" ? "desc" : "asc";
    setSort((s) => (s?.key !== c.key ? { key: c.key, dir: first } : s.dir === first ? { key: c.key, dir: first === "asc" ? "desc" : "asc" } : null));
  };
  const reset = () => {
    setQuery("");
    setSelected({});
    setPage(1);
  };
  const columnKeys = new Set(columns.map((c) => c.key));
  /** Facets drawn in a column heading; the rest stay in the toolbar. */
  const headerFacet = new Map(
    facets.filter((f) => columnKeys.has(f.column ?? f.key) && !hidden.has(f.column ?? f.key)).map((f) => [f.column ?? f.key, f] as const),
  );
  const toolbarFacets = facets.filter((f) => !headerFacet.has(f.column ?? f.key) || (selected[f.key]?.length ?? 0) > 0);
  const withAvatar = (c: DataColumn) => c.avatar ?? AVATAR_KEYS.has(c.key);
  const hide = (c: DataColumn) => (c.hideBelow === "md" ? "hidden md:table-cell" : c.hideBelow === "lg" ? "hidden lg:table-cell" : "");
  const align = (c: DataColumn) => (c.align === "right" ? "text-right" : c.align === "center" ? "text-center" : "");

  const exportCsv = () => {
    const cols = visibleColumns.filter((c) => !c.srOnlyHeader);
    const escape = (s: string) => (/[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s);
    const lines = [cols.map((c) => escape(c.header)).join(",")];
    for (const r of filtered) {
      lines.push(
        cols
          .map((c) => {
            const explicit = r.export?.[c.key];
            return escape(explicit !== undefined ? csvValue(undefined, explicit) : csvValue(c.format, r.sort?.[c.key]));
          })
          .join(","),
      );
    }
    const blob = new Blob([`﻿${lines.join("\r\n")}`], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${noun.replace(/\s+/g, "-").toLowerCase()}-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div
      className={cn(
        "overflow-hidden rounded-xl border bg-card shadow-card",
        // Inside a card it sits flush with the card's edges, like a plain table.
        "in-data-[slot=card-content]:-mx-(--card-px) in-data-[slot=card-content]:rounded-none in-data-[slot=card-content]:border-0 in-data-[slot=card-content]:shadow-none in-data-[slot=card-content]:first:-mt-(--card-py) in-data-[slot=card-content]:last:-mb-(--card-py)",
        className,
      )}
    >
      {/* The inner table must not bleed again: it is already at the edges. */}
      {/* The toolbar lays out by the table's own width, so it also fits in narrow panels. */}
      <div className="@container [--card-px:0px] [--card-py:0px]">
      <div className="flex flex-col gap-2 border-b bg-surface-100 px-3 py-2 @3xl:flex-row @3xl:items-center">
        <div className="flex flex-1 flex-wrap items-center gap-2">
          {searchPlaceholder !== null ? (
            <div className="relative w-full @md:w-72">
              <SearchIcon
                className={cn("pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2", query ? "text-brand" : "text-foreground-lighter")}
                aria-hidden
              />
              <Input
                type="search"
                value={query}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setPage(1);
                }}
                placeholder={searchPlaceholder}
                aria-label={searchPlaceholder}
                className={cn("h-8 bg-card pl-8 text-[13px]", query && "border-brand/50 bg-brand/5")}
              />
            </div>
          ) : null}
          {toolbarFacets.map((f) => (
            <FacetFilter
              key={f.key}
              facet={f}
              counts={facetCounts[f.key] ?? new Map()}
              selected={selected[f.key] ?? []}
              onChange={(values) => {
                setSelected((s) => ({ ...s, [f.key]: values }));
                setPage(1);
              }}
            />
          ))}
          {filtering ? (
            <Button variant="ghost" size="sm" className="text-foreground-lighter" onClick={reset}>
              <XIcon /> Reset
            </Button>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-[13px] text-foreground-lighter">
          <span className="mr-1.5 tabular-nums">
            {filtering ? `${filtered.length.toLocaleString("en-AU")} of ` : ""}
            {rows.length.toLocaleString("en-AU")} {noun}
          </span>
          {analysis && rows.length > 0 ? (
            <Button variant={analysing ? "secondary" : "outline"} size="sm" onClick={() => setAnalysing((v) => !v)} aria-expanded={analysing}>
              <ChartColumnBigIcon /> Analyse
            </Button>
          ) : null}
          <ColumnsMenu columns={columns} hidden={hidden} onChange={setHidden} />
          <Button variant="outline" size="sm" onClick={exportCsv} disabled={filtered.length === 0} title="Download the rows that match as CSV">
            <DownloadIcon /> Export
          </Button>
          {actions}
        </div>
      </div>

      {analysing ? <AnalysisPanel rows={filtered} columns={columns} facets={facets} noun={noun} /> : null}

      {filtered.length === 0 ? (
        <div>{filtering ? <p className="px-4 py-10 text-center text-sm text-foreground-lighter">Nothing matches these filters.</p> : empty}</div>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              {visibleColumns.map((c) => {
                const sorted = sort?.key === c.key ? sort.dir : null;
                return (
                  <TableHead
                    key={c.key}
                    className={cn(align(c), hide(c), c.className)}
                    aria-sort={sorted ? (sorted === "asc" ? "ascending" : "descending") : undefined}
                  >
                    {c.srOnlyHeader ? (
                      <span className="sr-only">{c.header}</span>
                    ) : sortable(c) ? (
                      <button
                        type="button"
                        onClick={() => toggleSort(c)}
                        className={cn(
                          "-mx-1 inline-flex items-center gap-1 rounded px-1 transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50",
                          sorted && "text-foreground",
                          c.align === "right" && "flex-row-reverse",
                        )}
                      >
                        {c.header}
                        {sorted === "asc" ? (
                          <ArrowUpIcon className="size-3" aria-hidden />
                        ) : sorted === "desc" ? (
                          <ArrowDownIcon className="size-3" aria-hidden />
                        ) : (
                          <ArrowUpDownIcon className="size-3 opacity-40" aria-hidden />
                        )}
                      </button>
                    ) : (
                      c.header
                    )}
                    {headerFacet.has(c.key) ? (
                      <HeaderFacet
                        facet={headerFacet.get(c.key)!}
                        counts={facetCounts[headerFacet.get(c.key)!.key] ?? new Map()}
                        selected={selected[headerFacet.get(c.key)!.key] ?? []}
                        onChange={(values) => {
                          setSelected((s) => ({ ...s, [headerFacet.get(c.key)!.key]: values }));
                          setPage(1);
                        }}
                      />
                    ) : null}
                  </TableHead>
                );
              })}
            </TableRow>
          </TableHeader>
          <TableBody>
            {visible.map((r) => (
              <TableRow key={r.id}>
                {visibleColumns.map((c) => (
                  <TableCell key={c.key} className={cn(align(c), hide(c), c.className)}>
                    {withAvatar(c) && avatarName(r, c.key) ? (
                      <div className="flex min-w-0 items-center gap-2.5">
                        <NameAvatar name={avatarName(r, c.key)!} />
                        <div className="min-w-0">{r.cells[c.key] ?? "—"}</div>
                      </div>
                    ) : (
                      (r.cells[c.key] ?? (c.srOnlyHeader ? null : "—"))
                    )}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
          {summaryColumns.length > 0 ? (
            <TableFooter>
              <TableRow>
                {visibleColumns.map((c, i) => (
                  <TableCell key={c.key} className={cn(align(c), hide(c), "font-medium tabular-nums")}>
                    {c.summary ? (
                      <SummaryCell column={c} rows={filtered} />
                    ) : i === 0 ? (
                      <span className="text-xs text-foreground-lighter">
                        {filtering ? "Matching" : "All"} {filtered.length.toLocaleString("en-AU")} {noun}
                      </span>
                    ) : null}
                  </TableCell>
                ))}
              </TableRow>
            </TableFooter>
          ) : null}
        </Table>
      )}

      {filtered.length > PAGE_SIZES[0]! ? (
        <div className="flex flex-col gap-2 border-t bg-surface-75 px-4 py-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] text-foreground-lighter">
            <p aria-live="polite">
              <span className="font-medium text-foreground tabular-nums">{((current - 1) * pageSize + 1).toLocaleString("en-AU")}</span>–
              <span className="font-medium text-foreground tabular-nums">{Math.min(current * pageSize, filtered.length).toLocaleString("en-AU")}</span> of{" "}
              <span className="font-medium text-foreground tabular-nums">{filtered.length.toLocaleString("en-AU")}</span> {noun}
            </p>
            <label className="flex items-center gap-2">
              Rows per page
              <Select
                value={String(pageSize)}
                onValueChange={(v) => {
                  setPageSize(Number(v));
                  setPage(1);
                }}
              >
                <SelectTrigger size="sm" className="h-7 w-[4.5rem] text-[13px]" aria-label="Rows per page">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PAGE_SIZES.map((n) => (
                    <SelectItem key={n} value={String(n)}>
                      {n}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </label>
          </div>
          <nav aria-label="Pages" className="flex items-center gap-1">
            <button type="button" className={cn(CIRCLE, "border bg-card text-foreground-light hover:bg-surface-200 disabled:pointer-events-none disabled:opacity-40")} disabled={current <= 1} onClick={() => setPage(current - 1)} aria-label="Previous page">
              <ChevronLeftIcon className="size-4" aria-hidden />
            </button>
            <PageNumbers current={current} pages={pages} onSelect={setPage} />
            <button type="button" className={cn(CIRCLE, "border bg-card text-foreground-light hover:bg-surface-200 disabled:pointer-events-none disabled:opacity-40")} disabled={current >= pages} onClick={() => setPage(current + 1)} aria-label="Next page">
              <ChevronRightIcon className="size-4" aria-hidden />
            </button>
          </nav>
        </div>
      ) : null}
      </div>
    </div>
  );
}

function numbersOf(rows: readonly DataRow[], key: string): number[] {
  const out: number[] = [];
  for (const r of rows) {
    const v = r.sort?.[key];
    if (typeof v === "number" && Number.isFinite(v)) out.push(v);
  }
  return out;
}

const SUMMARY_LABELS = { sum: "Total", avg: "Average", median: "Median", min: "Lowest", max: "Highest" } as const;

function SummaryCell({ column, rows }: { column: DataColumn; rows: readonly DataRow[] }) {
  const d = describe(numbersOf(rows, column.key));
  if (!d || !column.summary) return <>—</>;
  const pick = { sum: d.sum, avg: d.mean, median: d.median, min: d.min, max: d.max }[column.summary];
  return (
    <span className="inline-flex flex-col items-end leading-tight">
      <span className="text-[10px] font-normal tracking-wide text-foreground-lighter uppercase">{SUMMARY_LABELS[column.summary]}</span>
      {formatValue(column.format === "count" && (column.summary === "avg" || column.summary === "median") ? "number" : (column.format ?? "number"), pick)}
    </span>
  );
}

/** Multi-select filter with a count beside each option (counts reflect the other filters). */
function FacetFilter({
  facet,
  counts,
  selected,
  onChange,
}: {
  facet: DataFacet;
  counts: Map<string, number>;
  selected: string[];
  onChange: (values: string[]) => void;
}) {
  const label =
    selected.length === 0
      ? facet.allLabel
      : selected.length === 1
        ? (facet.options.find((o) => o.value === selected[0])?.label ?? facet.label)
        : facet.label;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          aria-label={`${facet.label}: ${selected.length === 0 ? facet.allLabel : `${selected.length} selected`}`}
          className={cn("max-w-56 bg-card text-[13px]", selected.length > 0 && "border-brand/50 bg-brand/5 text-brand")}
        >
          <ListFilterIcon />
          <span className="truncate">{label}</span>
          {selected.length > 1 ? (
            <Badge variant="secondary" className="h-4.5 px-1.5 tabular-nums">
              {selected.length}
            </Badge>
          ) : null}
        </Button>
      </DropdownMenuTrigger>
      <FacetMenu facet={facet} counts={counts} selected={selected} onChange={onChange} />
    </DropdownMenu>
  );
}

function ColumnsMenu({ columns, hidden, onChange }: { columns: DataColumn[]; hidden: Set<string>; onChange: (next: Set<string>) => void }) {
  const choosable = columns.filter((c) => !c.srOnlyHeader);
  if (choosable.length < 3) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" aria-label="Choose columns">
          <Columns3Icon /> Columns
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel className="text-xs text-foreground-lighter">Show columns</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {choosable.map((c, i) => (
          <DropdownMenuCheckboxItem
            key={c.key}
            checked={!hidden.has(c.key)}
            disabled={i === 0}
            onSelect={(e) => e.preventDefault()}
            onCheckedChange={(on) => {
              const next = new Set(hidden);
              if (on) next.delete(c.key);
              else next.add(c.key);
              onChange(next);
            }}
          >
            {c.header}
          </DropdownMenuCheckboxItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const isoLike = /^\d{4}-\d{2}-\d{2}/;

function measureFormat(c: DataColumn, rows: readonly DataRow[]): ValueFormat | null {
  if (c.measure === false) return null;
  if (c.format) return NUMERIC.has(c.format) ? c.format : null;
  // Unannotated right-aligned numeric columns are treated as plain numbers.
  if (c.align !== "right") return null;
  return rows.some((r) => typeof r.sort?.[c.key] === "number") ? "number" : null;
}

function isDateColumn(c: DataColumn, rows: readonly DataRow[]): boolean {
  if (c.format) return c.format === "date";
  const sample = rows.find((r) => typeof r.sort?.[c.key] === "string")?.sort?.[c.key];
  return typeof sample === "string" && isoLike.test(sample);
}

type Grouped = { key: string; label: string; count: number; value: number };

/** Rows grouped by a facet: the count, or the measure's total (summable formats) or mean. */
function groupRows(rows: readonly DataRow[], group: DataFacet | undefined, measureKey: string | undefined, summable: boolean): Grouped[] {
  if (!group) return [];
  const map = new Map<string, { count: number; values: number[] }>();
  for (const r of rows) {
    const k = r.facets?.[group.key] ?? "";
    const entry = map.get(k) ?? { count: 0, values: [] };
    entry.count += 1;
    const v = measureKey ? r.sort?.[measureKey] : undefined;
    if (typeof v === "number" && Number.isFinite(v)) entry.values.push(v);
    map.set(k, entry);
  }
  return [...map.entries()]
    .map(([k, e]) => {
      const d = describe(e.values);
      const value = !measureKey ? e.count : summable ? (d?.sum ?? 0) : (d?.mean ?? 0);
      return { key: k, label: group.options.find((o) => o.value === k)?.label ?? (k || "None"), count: e.count, value };
    })
    .toSorted((a, b) => b.value - a.value);
}

/** Distributions, descriptive statistics and a group-by for the rows that match the filters. */
function AnalysisPanel({ rows, columns, facets, noun }: { rows: readonly DataRow[]; columns: DataColumn[]; facets: DataFacet[]; noun: string }) {
  const measures = columns
    .filter((c) => !c.srOnlyHeader)
    .flatMap((c) => {
      const format = measureFormat(c, rows);
      return format ? [{ column: c, format }] : [];
    });
  const dates = columns.filter((c) => !c.srOnlyHeader && isDateColumn(c, rows));
  const [groupBy, setGroupBy] = useState(facets[0]?.key ?? "");
  const [measure, setMeasure] = useState("__count");

  const group = facets.find((f) => f.key === groupBy);
  const chosen = measures.find((m) => m.column.key === measure);
  const summable = chosen ? SUMMABLE.has(chosen.format) : true;
  const grouped = groupRows(rows, group, chosen?.column.key, summable);
  const groupedTotal = grouped.reduce((a, g) => a + g.value, 0);
  const maxValue = grouped[0]?.value || 1;
  const valueFormat: ValueFormat = chosen ? chosen.format : "count";
  const measureLabel = chosen ? `${summable ? "Total" : "Average"} ${chosen.column.header.toLowerCase()}` : `Number of ${noun}`;

  if (rows.length === 0) return null;
  return (
    <div className="space-y-5 border-b bg-surface-100/60 p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-[13px] font-semibold text-foreground">
          Analysis of {rows.length.toLocaleString("en-AU")} {noun}
        </h3>
        <p className="text-xs text-foreground-lighter">Based on the rows that match the current search and filters.</p>
      </div>

      {measures.length > 0 ? (
        <div className="overflow-x-auto rounded-lg border bg-card">
          <table className="w-full text-[13px]">
            <caption className="sr-only">Descriptive statistics</caption>
            <thead>
              <tr className="border-b text-xs text-foreground-lighter">
                {["Measure", "Count", "Total", "Mean", "Median", "Lowest", "Highest", "Std dev"].map((h, i) => (
                  <th key={h} scope="col" className={cn("px-3 py-2 font-medium", i === 0 ? "text-left" : "text-right")}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {measures.map(({ column, format }) => {
                const d = describe(numbersOf(rows, column.key));
                const cell = (v: number | undefined, f: ValueFormat = format) => (d && v !== undefined ? formatValue(f, v) : "—");
                // Averages and spread of whole counts keep their decimals.
                const spread: ValueFormat = format === "count" ? "number" : format;
                return (
                  <tr key={column.key} className="border-b last:border-0">
                    <th scope="row" className="px-3 py-2 text-left font-medium text-foreground">
                      {column.header}
                    </th>
                    <td className="px-3 py-2 text-right tabular-nums">{d ? d.n.toLocaleString("en-AU") : "0"}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{SUMMABLE.has(format) ? cell(d?.sum) : "—"}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{cell(d?.mean, spread)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{cell(d?.median, spread)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{cell(d?.min)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{cell(d?.max)}</td>
                    <td className="px-3 py-2 text-right tabular-nums">{d && d.n > 1 ? formatValue(spread, d.sd) : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}

      {dates.length > 0 ? (
        <div className="flex flex-wrap gap-x-6 gap-y-1 text-[13px]">
          {dates.map((c) => {
            const values = rows
              .map((r) => r.sort?.[c.key])
              .filter((v): v is string => typeof v === "string" && isoLike.test(v))
              .toSorted();
            if (values.length === 0) return null;
            return (
              <span key={c.key} className="text-foreground-light">
                <span className="text-foreground-lighter">{c.header}:</span> {formatValue("date", values[0])} – {formatValue("date", values[values.length - 1])}
              </span>
            );
          })}
        </div>
      ) : null}

      {facets.length > 0 ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2 text-[13px]">
            <span className="text-foreground-lighter">Group by</span>
            <Select value={groupBy} onValueChange={setGroupBy}>
              <SelectTrigger size="sm" className="w-auto min-w-36" aria-label="Group by">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {facets.map((f) => (
                  <SelectItem key={f.key} value={f.key}>
                    {f.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <span className="text-foreground-lighter">showing</span>
            <Select value={measure} onValueChange={setMeasure}>
              <SelectTrigger size="sm" className="w-auto min-w-36" aria-label="Measure">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__count">Number of {noun}</SelectItem>
                {measures.map((m) => (
                  <SelectItem key={m.column.key} value={m.column.key}>
                    {SUMMABLE.has(m.format) ? "Total" : "Average"} {m.column.header.toLowerCase()}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="overflow-x-auto rounded-lg border bg-card">
            <table className="w-full text-[13px]">
              <caption className="sr-only">
                {measureLabel} by {group?.label}
              </caption>
              <thead>
                <tr className="border-b text-xs text-foreground-lighter">
                  <th scope="col" className="px-3 py-2 text-left font-medium">
                    {group?.label}
                  </th>
                  <th scope="col" className="w-2/5 px-3 py-2 text-left font-medium">
                    <span className="sr-only">Bar</span>
                  </th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">
                    {chosen ? (summable ? "Total" : "Average") : "Count"}
                  </th>
                  <th scope="col" className="px-3 py-2 text-right font-medium">
                    {summable ? "Share" : "Rows"}
                  </th>
                </tr>
              </thead>
              <tbody>
                {grouped.map((g) => {
                  const share = groupedTotal > 0 ? g.value / groupedTotal : 0;
                  return (
                    <tr key={g.key} className="border-b last:border-0">
                      <th scope="row" className="px-3 py-1.5 text-left font-normal text-foreground">
                        {g.label}
                      </th>
                      <td className="px-3 py-1.5">
                        <div className="h-2 w-full overflow-hidden rounded-full bg-surface-200" aria-hidden>
                          <div className="h-full rounded-full bg-[var(--viz-1)]" style={{ width: `${Math.max(0, (g.value / maxValue) * 100)}%` }} />
                        </div>
                      </td>
                      <td className="px-3 py-1.5 text-right tabular-nums">{formatValue(valueFormat, g.value)}</td>
                      <td className="px-3 py-1.5 text-right text-foreground-lighter tabular-nums">
                        {summable ? `${(share * 100).toFixed(share < 0.1 ? 1 : 0)}%` : g.count.toLocaleString("en-AU")}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function PageNumbers({ current, pages, onSelect }: { current: number; pages: number; onSelect: (p: number) => void }) {
  const items: (number | "gap")[] = [];
  for (let p = 1; p <= pages; p++) {
    if (p === 1 || p === pages || Math.abs(p - current) <= 1) items.push(p);
    else if (items[items.length - 1] !== "gap") items.push("gap");
  }
  return (
    <span className="hidden items-center gap-1 sm:flex">
      {items.map((p, i) =>
        p === "gap" ? (
          <span key={`gap-${i}`} aria-hidden className="inline-flex size-8 items-center justify-center text-foreground-lighter">
            …
          </span>
        ) : (
          <button
            key={p}
            type="button"
            className={cn(
              CIRCLE,
              p === current ? "bg-brand-button text-brand-button-foreground shadow-card" : "text-foreground-light hover:bg-surface-200 hover:text-foreground",
            )}
            onClick={() => onSelect(p)}
            aria-current={p === current ? "page" : undefined}
            aria-label={`Page ${p}`}
          >
            {p.toLocaleString("en-AU")}
          </button>
        ),
      )}
    </span>
  );
}

const CIRCLE =
  "inline-flex size-8 shrink-0 items-center justify-center rounded-full text-[13px] font-medium tabular-nums transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50";

/** Columns that name a business or person get an initials chip unless they opt out. */
const AVATAR_KEYS = new Set(["business", "client", "customer"]);

function avatarName(r: DataRow, key: string): string | null {
  const v = r.export?.[key] ?? r.sort?.[key];
  return typeof v === "string" && v.trim() ? v : null;
}

/** A facet as a filter icon in its column's heading, as on All Businesses. */
function HeaderFacet({
  facet,
  counts,
  selected,
  onChange,
}: {
  facet: DataFacet;
  counts: Map<string, number>;
  selected: string[];
  onChange: (values: string[]) => void;
}) {
  const active = selected.length > 0;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`Filter by ${facet.label.toLowerCase()}${active ? `: ${selected.length} selected` : ""}`}
          className={cn(
            "relative ml-1 inline-flex size-6 items-center justify-center rounded-md align-middle transition-colors outline-none hover:bg-surface-200 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 data-[state=open]:bg-surface-200",
            active ? "text-brand" : "text-foreground-lighter",
          )}
        >
          <ListFilterIcon className="size-3.5" aria-hidden />
          {active ? <span aria-hidden className="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-brand" /> : null}
        </button>
      </DropdownMenuTrigger>
      <FacetMenu facet={facet} counts={counts} selected={selected} onChange={onChange} />
    </DropdownMenu>
  );
}

function FacetMenu({
  facet,
  counts,
  selected,
  onChange,
}: {
  facet: DataFacet;
  counts: Map<string, number>;
  selected: string[];
  onChange: (values: string[]) => void;
}) {
  return (
    <DropdownMenuContent align="start" className="max-h-80 w-64 overflow-y-auto tracking-normal normal-case">
      <DropdownMenuLabel className="text-xs text-foreground-lighter">{facet.label}</DropdownMenuLabel>
      <DropdownMenuSeparator />
      {facet.options.map((o) => {
        const n = counts.get(o.value) ?? 0;
        const checked = selected.includes(o.value);
        return (
          <DropdownMenuCheckboxItem
            key={o.value}
            checked={checked}
            disabled={n === 0 && !checked}
            onSelect={(e) => e.preventDefault()}
            onCheckedChange={(on) => onChange(on ? [...selected, o.value] : selected.filter((v) => v !== o.value))}
          >
            <span className="truncate">{o.label}</span>
            <span className="ml-auto pl-3 text-xs text-foreground-lighter tabular-nums">{n.toLocaleString("en-AU")}</span>
          </DropdownMenuCheckboxItem>
        );
      })}
      {selected.length > 0 ? (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => onChange([])}>
            <XIcon /> Clear
          </DropdownMenuItem>
        </>
      ) : null}
    </DropdownMenuContent>
  );
}
