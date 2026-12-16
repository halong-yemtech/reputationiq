import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

/** Table view for a breakdown chart (ChartCard `table`): label, exact value and share of the total. */
export function BreakdownTable({
  rows,
  label = "Status",
  valueHeader = "Count",
  format = (v: number) => v.toLocaleString("en-AU"),
}: {
  rows: readonly { label: string; value: number }[];
  label?: string;
  valueHeader?: string;
  format?: (value: number) => string;
}) {
  const total = rows.reduce((s, r) => s + r.value, 0);
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>{label}</TableHead>
          <TableHead className="text-right">{valueHeader}</TableHead>
          <TableHead className="text-right">Share</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((r) => (
          <TableRow key={r.label}>
            <TableCell>{r.label}</TableCell>
            <TableCell className="text-right tabular-nums">{format(r.value)}</TableCell>
            <TableCell className="text-right tabular-nums">{total ? Math.round((r.value / total) * 100) : 0}%</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
