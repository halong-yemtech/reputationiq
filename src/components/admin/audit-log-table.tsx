"use client";

import { useInfiniteQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { DateTime } from "@/components/common/date-time";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { AUDIT_PAGE_SIZE, fetchAuditLogs, type AuditRow } from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/client";

function Change({ before, after }: { before: unknown; after: unknown }) {
  if (before == null && after == null) return null;
  return (
    <details className="text-xs">
      <summary className="cursor-pointer text-muted-foreground">Changes</summary>
      <pre className="mt-1 max-w-xl overflow-x-auto rounded bg-muted p-2 text-[11px]">
        {JSON.stringify({ before, after }, null, 2)}
      </pre>
    </details>
  );
}

export function AuditLogTable({
  organisationId,
  initialRows,
  actorNames,
}: {
  organisationId: string;
  initialRows: AuditRow[];
  actorNames: Record<string, string>;
}) {
  const supabase = useMemo(() => createClient(), []);
  const query = useInfiniteQuery({
    queryKey: ["audit", organisationId],
    queryFn: ({ pageParam }) => fetchAuditLogs(supabase, organisationId, pageParam),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (last) => (last.length === AUDIT_PAGE_SIZE ? last[last.length - 1]?.id : undefined),
    initialData: { pages: [initialRows], pageParams: [undefined] },
  });
  const rows = query.data.pages.flat();
  return (
    <div className="space-y-3">
      <Card>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>When</TableHead>
                <TableHead>Who</TableHead>
                <TableHead>Action</TableHead>
                <TableHead>Reason</TableHead>
                <TableHead>Detail</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.id}>
                  <TableCell>
                    <DateTime value={r.occurred_at} relative={false} />
                  </TableCell>
                  <TableCell className="text-sm">
                    {r.actor_type === "user" && r.actor_id ? (actorNames[r.actor_id] ?? "Staff member") : r.actor_type}
                  </TableCell>
                  <TableCell>
                    <div className="font-mono text-xs">{r.action}</div>
                    <div className="text-xs text-muted-foreground">
                      {r.entity_type}
                      {r.entity_id ? ` ${r.entity_id.slice(0, 8)}` : ""}
                    </div>
                  </TableCell>
                  <TableCell className="max-w-xs text-sm">{r.reason ?? <span className="text-muted-foreground">—</span>}</TableCell>
                  <TableCell>
                    <Change before={r.before_state} after={r.after_state} />
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
      {query.hasNextPage ? (
        <Button variant="outline" onClick={() => void query.fetchNextPage()} disabled={query.isFetchingNextPage}>
          {query.isFetchingNextPage ? "Loading…" : "Load older entries"}
        </Button>
      ) : null}
    </div>
  );
}
