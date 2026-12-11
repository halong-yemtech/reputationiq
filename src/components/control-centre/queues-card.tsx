import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { ControlCentreSnapshot } from "@/lib/control-centre/snapshot";
import { QUEUES } from "@/lib/jobs/types";

const QUEUE_LABELS: Record<string, string> = {
  jobs_critical: "Critical",
  jobs_default: "Default",
  jobs_bulk: "Bulk",
};

export function QueuesCard({ snapshot }: { snapshot: ControlCentreSnapshot }) {
  const byName = new Map(snapshot.queues.map((q) => [q.queue_name, q]));
  return (
    <Card>
      <CardHeader>
        <CardTitle>Queues</CardTitle>
        <CardDescription>
          Workers drain queues in priority order. Last 24 hours: {snapshot.last_24h.succeeded} succeeded,{" "}
          {snapshot.last_24h.dead_lettered} dead-lettered.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Queue</TableHead>
              <TableHead className="text-right">Ready</TableHead>
              <TableHead className="text-right">Scheduled</TableHead>
              <TableHead className="text-right">Running</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {QUEUES.map((name) => {
              const q = byName.get(name);
              return (
                <TableRow key={name}>
                  <TableCell>{QUEUE_LABELS[name]}</TableCell>
                  <TableCell className="text-right tabular-nums">{q?.ready ?? 0}</TableCell>
                  <TableCell className="text-right tabular-nums">{q?.scheduled ?? 0}</TableCell>
                  <TableCell className="text-right tabular-nums">{q?.running ?? 0}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
