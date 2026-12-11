"use client";

import {
  createColumnHelper,
  createSortedRowModel,
  rowSortingFeature,
  sortFn_alphanumeric,
  sortFn_datetime,
  tableFeatures,
  useTable,
} from "@tanstack/react-table";
import { ArrowDownIcon, ArrowUpDownIcon, ArrowUpIcon } from "lucide-react";
import { DateTime } from "@/components/common/date-time";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { JobRow } from "@/lib/data/queries";

const features = tableFeatures({
  rowSortingFeature,
  sortedRowModel: createSortedRowModel(),
  sortFns: { alphanumeric: sortFn_alphanumeric, datetime: sortFn_datetime },
});

const helper = createColumnHelper<typeof features, JobRow>();

const columns = helper.columns([
  helper.accessor("handler_key", {
    header: "Handler",
    sortFn: "alphanumeric",
    cell: (info) => (
      <span className="font-mono text-xs">
        {info.getValue()}
        {info.row.original.is_synthetic ? <span className="ml-1 text-muted-foreground">(synthetic)</span> : null}
      </span>
    ),
  }),
  helper.accessor("status", {
    header: "Status",
    sortFn: "alphanumeric",
    cell: (info) => {
      const row = info.row.original;
      return (
        <div className="flex flex-col gap-0.5">
          <StatusBadge tone={toneForStatus(info.getValue())} className="w-fit">
            {humanise(info.getValue())}
          </StatusBadge>
          {row.waiting_reason ? <span className="text-xs text-muted-foreground">{row.waiting_reason}</span> : null}
          {row.last_error && row.status !== "succeeded" ? (
            <span className="line-clamp-1 max-w-xs text-xs text-muted-foreground" title={row.last_error}>
              {row.last_error}
            </span>
          ) : null}
        </div>
      );
    },
  }),
  helper.accessor((row) => `${row.attempts}/${row.max_attempts}`, {
    id: "attempts",
    header: "Attempts",
    enableSorting: false,
    cell: (info) => <span className="tabular-nums">{info.getValue()}</span>,
  }),
  helper.accessor("queue_name", { header: "Queue", sortFn: "alphanumeric" }),
  helper.accessor("created_at", {
    header: "Created",
    sortFn: "datetime",
    cell: (info) => <DateTime value={info.getValue()} />,
  }),
]);

export function RecentJobsTable({
  rows,
  title = "Recent jobs",
  description = "The 50 most recent background jobs for this organisation.",
  emptyText = "No jobs yet. Run a self-test to see one.",
}: {
  rows: JobRow[];
  title?: string;
  description?: string;
  emptyText?: string;
}) {
  const table = useTable({ features, columns, data: rows });

  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">{emptyText}</p>
        ) : (
          <Table>
            <TableHeader>
              {table.getHeaderGroups().map((group) => (
                <TableRow key={group.id}>
                  {group.headers.map((header) => {
                    const sorted = header.column.getIsSorted();
                    const canSort = header.column.getCanSort();
                    return (
                      <TableHead
                        key={header.id}
                        aria-sort={sorted === "asc" ? "ascending" : sorted === "desc" ? "descending" : undefined}
                      >
                        {canSort ? (
                          <button
                            type="button"
                            className="inline-flex items-center gap-1 hover:text-foreground"
                            onClick={header.column.getToggleSortingHandler()}
                          >
                            <table.FlexRender header={header} />
                            {sorted === "asc" ? (
                              <ArrowUpIcon className="size-3" aria-hidden />
                            ) : sorted === "desc" ? (
                              <ArrowDownIcon className="size-3" aria-hidden />
                            ) : (
                              <ArrowUpDownIcon className="size-3 opacity-40" aria-hidden />
                            )}
                          </button>
                        ) : (
                          <table.FlexRender header={header} />
                        )}
                      </TableHead>
                    );
                  })}
                </TableRow>
              ))}
            </TableHeader>
            <TableBody>
              {table.getRowModel().rows.map((row) => (
                <TableRow key={row.id}>
                  {row.getAllCells().map((cell) => (
                    <TableCell key={cell.id}>
                      <table.FlexRender cell={cell} />
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
