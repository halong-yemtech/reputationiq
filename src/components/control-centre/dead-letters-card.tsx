"use client";

import { RotateCcwIcon, Trash2Icon } from "lucide-react";
import { toast } from "sonner";
import { DateTime } from "@/components/common/date-time";
import { ReasonDialog } from "@/components/common/reason-dialog";
import { StatusBadge } from "@/components/common/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { DeadLetterRow } from "@/lib/data/queries";
import { discardDeadLetter, retryDeadLetter } from "@/server/actions/automation";

export function DeadLettersCard({
  rows,
  canManage,
  onChanged,
}: {
  rows: DeadLetterRow[];
  canManage: boolean;
  onChanged: () => void;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Dead letters</CardTitle>
        <CardDescription>
          Jobs that failed permanently or used up their retries. Replay re-queues the job with a fresh retry budget (the
          handler must be idempotent); discard closes it with a note. Both are audited.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing needs attention.</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Handler</TableHead>
                <TableHead>Failure</TableHead>
                <TableHead>Failed</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((row) => (
                <TableRow key={row.id}>
                  <TableCell className="font-mono text-xs">{row.handler_key}</TableCell>
                  <TableCell className="max-w-md">
                    <div className="flex flex-col gap-1">
                      <StatusBadge tone="critical" className="w-fit">
                        {row.error_class ?? "unknown"} · {row.attempts} attempt{row.attempts === 1 ? "" : "s"}
                      </StatusBadge>
                      <span className="line-clamp-2 text-xs text-muted-foreground" title={row.last_error ?? undefined}>
                        {row.last_error ?? "No error message"}
                      </span>
                    </div>
                  </TableCell>
                  <TableCell>
                    <DateTime value={row.failed_at} />
                  </TableCell>
                  <TableCell>
                    <div className="flex justify-end gap-2">
                      <ReasonDialog
                        trigger={
                          <Button size="sm" variant="outline" disabled={!canManage}>
                            <RotateCcwIcon /> Replay
                          </Button>
                        }
                        title="Replay this job?"
                        description="The job is queued again with its original payload and a fresh retry budget."
                        confirmLabel="Replay"
                        reasonLabel="Note"
                        required={false}
                        onConfirm={async (note) => {
                          const result = await retryDeadLetter({ deadLetterId: row.id, note });
                          if (result.ok) {
                            toast.success("Job re-queued.");
                            onChanged();
                          }
                          return result;
                        }}
                      />
                      <ReasonDialog
                        trigger={
                          <Button size="sm" variant="ghost" disabled={!canManage}>
                            <Trash2Icon /> Discard
                          </Button>
                        }
                        title="Discard this job?"
                        description="The job will not run again. Record why so the decision can be reviewed later."
                        confirmLabel="Discard"
                        reasonLabel="Why discard it?"
                        required
                        destructive
                        onConfirm={async (note) => {
                          const result = await discardDeadLetter({ deadLetterId: row.id, note });
                          if (result.ok) {
                            toast.success("Dead letter discarded.");
                            onChanged();
                          }
                          return result;
                        }}
                      />
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}
