"use client";

import { FlaskConicalIcon } from "lucide-react";
import { useState } from "react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { applyResponseMapping, mappingErrors, type MappedPage, type ResponseMapping } from "@/lib/providers/mapping";

type Outcome = { ok: true; page: MappedPage } | { ok: false; errors: string[] };

function run(mappingText: string, sample: string): Outcome {
  let mapping: unknown;
  try {
    mapping = JSON.parse(mappingText || "{}");
  } catch {
    return { ok: false, errors: ["The response mapping is not valid JSON."] };
  }
  if (!mapping || typeof mapping !== "object" || Array.isArray(mapping)) {
    return { ok: false, errors: ["The response mapping must be a JSON object of field paths."] };
  }
  const problems = mappingErrors(mapping as Record<string, unknown>);
  if (problems.length > 0) return { ok: false, errors: problems };
  let body: unknown;
  try {
    body = JSON.parse(sample);
  } catch {
    return { ok: false, errors: ["The sample response is not valid JSON."] };
  }
  try {
    return { ok: true, page: applyResponseMapping(body, mapping as ResponseMapping, true) };
  } catch (error) {
    return { ok: false, errors: [error instanceof Error ? error.message : "The mapping could not be applied."] };
  }
}

/**
 * Tries a response mapping against a pasted sample response, entirely in the
 * browser with the same code the worker uses. Nothing is sent to the
 * provider or the server.
 */
export function MappingTester({ mapping }: { mapping: string }) {
  const [sample, setSample] = useState("");
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  return (
    <Dialog onOpenChange={(open) => !open && setOutcome(null)}>
      <DialogTrigger asChild>
        <Button type="button" size="sm" variant="outline">
          <FlaskConicalIcon /> Test mapping
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Test the response mapping</DialogTitle>
          <DialogDescription>
            Paste a sample response from the provider&apos;s documentation. It is processed in your browser only; nothing is
            sent anywhere.
          </DialogDescription>
        </DialogHeader>
        <Field>
          <FieldLabel htmlFor="mapping-sample">Sample response (JSON)</FieldLabel>
          <Textarea
            id="mapping-sample"
            rows={8}
            className="font-mono text-xs"
            value={sample}
            onChange={(e) => setSample(e.target.value)}
          />
          <FieldDescription>Up to the first 100 items are mapped, as in a real call.</FieldDescription>
        </Field>
        <div className="flex justify-end">
          <Button type="button" onClick={() => setOutcome(run(mapping, sample))} disabled={!sample.trim()}>
            Run
          </Button>
        </div>
        {outcome && !outcome.ok ? (
          <Alert variant="destructive">
            <AlertDescription>
              <ul className="list-disc pl-4">
                {outcome.errors.map((e) => (
                  <li key={e}>{e}</li>
                ))}
              </ul>
            </AlertDescription>
          </Alert>
        ) : null}
        {outcome?.ok ? (
          <div className="space-y-3 text-sm" aria-live="polite">
            <p>
              {outcome.page.items.length} item(s) mapped, {outcome.page.rejected.length} rejected.
              {outcome.page.next_page ? ` Next page: ${outcome.page.next_page}.` : " No next page."}
              {outcome.page.total !== null ? ` Total reported: ${outcome.page.total}.` : ""}
            </p>
            {outcome.page.items.length > 0 ? (
              <div className="max-h-64 overflow-auto rounded-md border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>ID</TableHead>
                      <TableHead>Name</TableHead>
                      <TableHead>Location</TableHead>
                      <TableHead>Phone</TableHead>
                      <TableHead className="text-right">Rating</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {outcome.page.items.slice(0, 10).map((item) => (
                      <TableRow key={item.provider_business_id}>
                        <TableCell className="max-w-40 truncate font-mono text-xs">{item.provider_business_id}</TableCell>
                        <TableCell>{item.name}</TableCell>
                        <TableCell>{[item.suburb, item.state, item.postcode].filter(Boolean).join(" ") || "—"}</TableCell>
                        <TableCell className="font-mono text-xs">{item.phone ?? "—"}</TableCell>
                        <TableCell className="text-right">
                          {item.rating ?? "—"}
                          {item.review_count !== null && item.review_count !== undefined ? ` (${item.review_count})` : ""}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            ) : null}
            {outcome.page.rejected.length > 0 ? (
              <ul className="list-disc pl-4 text-xs text-foreground-light">
                {outcome.page.rejected.slice(0, 10).map((r) => (
                  <li key={r.index}>
                    Item {r.index + 1}: {r.reason}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
