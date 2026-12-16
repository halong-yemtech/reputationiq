"use client";

import { FileUpIcon, SquareIcon, UploadIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AU_STATES } from "@/lib/discovery/reference";
import { parseAbrNdjson } from "@/lib/imports/abr";
import { DATASETS, IMPORT_BATCH_SIZE, OPEN_DATASET_KEYS, type OpenDatasetKey } from "@/lib/imports/datasets";
import { convertOverpass } from "@/lib/imports/osm";
import { finishBusinessImport, importBusinessBatch, startBusinessImport, type ImportBatchResult } from "@/server/actions/data-sources";

/** Perth, as the market map defines it: 50 km around the CBD. */
const PERTH = { latitude: -31.9523, longitude: 115.8613, radiusKm: 50 };
const MAX_FILE_BYTES = 200 * 1024 * 1024;

interface Prepared {
  dataset: OpenDatasetKey;
  fileName: string;
  items: Record<string, unknown>[];
  read: number;
  skipped: Record<string, number>;
}

interface Progress {
  sent: number;
  total: number;
  totals: Omit<ImportBatchResult, "seq" | "items" | "duplicate">;
  done: boolean;
  status?: string;
}

const EMPTY_TOTALS = {
  businesses_created: 0,
  businesses_matched: 0,
  businesses_enriched: 0,
  candidates_created: 0,
  items_unmatched: 0,
  items_ambiguous: 0,
  items_invalid: 0,
};

const n = (v: number) => v.toLocaleString("en-AU");

/**
 * Import businesses from an open-data file the user chose. The file is read
 * and converted here, in the browser; only the mapped rows are uploaded, in
 * batches, so a large file never needs one long request.
 */
export function ImportPanel({ organisationId, simulation }: { organisationId: string; simulation: boolean }) {
  const router = useRouter();
  const [dataset, setDataset] = useState<OpenDatasetKey>("osm");
  const [state, setState] = useState("WA");
  const [region, setRegion] = useState("Perth");
  const [perthOnly, setPerthOnly] = useState(true);
  const [synthetic, setSynthetic] = useState(simulation);
  const [prepared, setPrepared] = useState<Prepared | null>(null);
  const [reading, setReading] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [running, setRunning] = useState(false);
  const stop = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const readFile = async (file: File | undefined) => {
    setPrepared(null);
    setProgress(null);
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) {
      toast.error("The file is larger than 200 MB. Split it, or narrow the export to the region.");
      return;
    }
    setReading(true);
    try {
      const text = await file.text();
      if (dataset === "osm") {
        let json: unknown;
        try {
          json = JSON.parse(text);
        } catch {
          toast.error("That is not a JSON file. Export from Overpass with [out:json] and out center.");
          return;
        }
        const r = convertOverpass(json, { defaultState: state, within: perthOnly ? PERTH : null });
        setPrepared({ dataset, fileName: file.name, items: r.items, read: r.read, skipped: r.skipped });
      } else {
        const r = parseAbrNdjson(text);
        setPrepared({ dataset, fileName: file.name, items: r.items, read: r.read, skipped: { invalid: r.invalid } });
      }
    } finally {
      setReading(false);
    }
  };

  const run = async () => {
    if (!prepared || prepared.items.length === 0) return;
    stop.current = false;
    setRunning(true);
    const started = await startBusinessImport({
      organisationId,
      dataset: prepared.dataset,
      regionLabel: region,
      fileName: prepared.fileName,
      isSynthetic: synthetic,
    });
    if (!started.ok) {
      toast.error(started.error);
      setRunning(false);
      return;
    }
    const importId = started.data.import_id;
    const totals = { ...EMPTY_TOTALS };
    const total = prepared.items.length;
    setProgress({ sent: 0, total, totals, done: false });
    let failure: string | null = null;
    for (let i = 0, seq = 1; i < total; i += IMPORT_BATCH_SIZE, seq += 1) {
      if (stop.current) break;
      const batch = prepared.items.slice(i, i + IMPORT_BATCH_SIZE);
      let res = await importBusinessBatch({ importId, seq, items: batch });
      // One retry: a repeated batch is recognised by its number and not applied twice.
      if (!res.ok) res = await importBusinessBatch({ importId, seq, items: batch });
      if (!res.ok) {
        failure = res.error;
        break;
      }
      for (const k of Object.keys(totals) as (keyof typeof totals)[]) totals[k] += res.data[k];
      setProgress({ sent: Math.min(total, i + batch.length), total, totals: { ...totals }, done: false });
    }
    const status = failure ? "failed" : stop.current ? "cancelled" : "completed";
    const finished = await finishBusinessImport({
      importId,
      status,
      reason: failure ? failure.slice(0, 450) : stop.current ? "Stopped by the user during upload." : "",
    });
    if (!finished.ok) toast.error(finished.error);
    setProgress((p) => (p ? { ...p, done: true, status } : p));
    setRunning(false);
    if (status === "completed") toast.success(`Import complete: ${n(totals.businesses_created)} new, ${n(totals.businesses_matched + totals.businesses_enriched)} matched.`);
    else if (failure) toast.error(`Import stopped: ${failure}`);
    router.refresh();
  };

  const meta = DATASETS[dataset];
  return (
    <div className="space-y-4">
      <div className="grid gap-4 md:grid-cols-4">
        <Field>
          <FieldLabel htmlFor="import-dataset">Dataset</FieldLabel>
          <Select
            value={dataset}
            onValueChange={(v) => {
              setDataset(v as OpenDatasetKey);
              setPrepared(null);
              if (fileInput.current) fileInput.current.value = "";
            }}
            disabled={running}
          >
            <SelectTrigger id="import-dataset" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {OPEN_DATASET_KEYS.map((key) => (
                <SelectItem key={key} value={key}>
                  {DATASETS[key].label} ({DATASETS[key].licence})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field>
          <FieldLabel htmlFor="import-region">Region</FieldLabel>
          <Input id="import-region" value={region} maxLength={80} onChange={(e) => setRegion(e.target.value)} disabled={running} />
        </Field>
        <Field>
          <FieldLabel htmlFor="import-state">State when the file has none</FieldLabel>
          <Select value={state} onValueChange={setState} disabled={running || dataset !== "osm"}>
            <SelectTrigger id="import-state" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {AU_STATES.map((s) => (
                <SelectItem key={s.code} value={s.code}>
                  {s.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field>
          <FieldLabel htmlFor="import-file">File</FieldLabel>
          <Input
            ref={fileInput}
            id="import-file"
            type="file"
            accept={dataset === "osm" ? ".json,application/json" : ".ndjson,.jsonl,.txt"}
            onChange={(e) => void readFile(e.target.files?.[0])}
            disabled={running}
          />
        </Field>
      </div>
      <div className="flex flex-wrap gap-x-6 gap-y-2">
        {dataset === "osm" ? (
          <Field orientation="horizontal" className="w-auto">
            <Checkbox id="import-perth" checked={perthOnly} onCheckedChange={(v) => setPerthOnly(v === true)} disabled={running} />
            <FieldLabel htmlFor="import-perth">Only within 50 km of the Perth CBD</FieldLabel>
          </Field>
        ) : null}
        <Field orientation="horizontal" className="w-auto">
          <Checkbox id="import-synthetic" checked={synthetic} onCheckedChange={(v) => setSynthetic(v === true)} disabled={running} />
          <FieldLabel htmlFor="import-synthetic">Test data (mark every business synthetic)</FieldLabel>
        </Field>
      </div>
      <FieldDescription>
        {meta.fileHint}. {meta.creates ? "Creates businesses and matches them to existing records." : "Match only: adds ABNs to businesses already on record with the same name and postcode; never creates businesses."}{" "}
        {meta.attribution}
      </FieldDescription>

      {reading ? <p className="text-sm text-foreground-light">Reading the file…</p> : null}
      {prepared ? (
        <div className="rounded-md border bg-surface-75 p-3 text-sm">
          <p className="font-medium text-foreground">
            {n(prepared.items.length)} {prepared.dataset === "osm" ? "businesses" : "entities"} ready from {n(prepared.read)} records in {prepared.fileName}
          </p>
          <p className="text-xs text-foreground-lighter">
            Skipped:{" "}
            {Object.entries(prepared.skipped)
              .filter(([, v]) => v > 0)
              .map(([k, v]) => `${n(v)} ${k.replace(/_/g, " ")}`)
              .join(", ") || "none"}
            .
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Button onClick={() => void run()} disabled={running || prepared.items.length === 0 || !region.trim()}>
              <UploadIcon /> {running ? "Importing…" : `Import ${n(prepared.items.length)}`}
            </Button>
            {running ? (
              <Button variant="outline" onClick={() => (stop.current = true)}>
                <SquareIcon /> Stop
              </Button>
            ) : null}
          </div>
        </div>
      ) : !reading ? (
        <p className="flex items-center gap-2 text-sm text-foreground-lighter">
          <FileUpIcon className="size-4" aria-hidden /> Choose a file to see what would be imported. Nothing is sent until you press Import.
        </p>
      ) : null}

      {progress ? (
        <div className="space-y-1.5" aria-live="polite">
          <div className="h-2 overflow-hidden rounded-full bg-surface-200" role="progressbar" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.sent}>
            <div className="h-full bg-brand-button transition-[width]" style={{ width: `${progress.total ? (progress.sent / progress.total) * 100 : 0}%` }} />
          </div>
          <p className="text-xs text-foreground-light">
            {progress.done ? `${progress.status === "completed" ? "Finished" : progress.status === "cancelled" ? "Stopped" : "Failed"}: ` : ""}
            {n(progress.sent)} of {n(progress.total)} sent · {n(progress.totals.businesses_created)} new · {n(progress.totals.businesses_matched)} matched ·{" "}
            {n(progress.totals.businesses_enriched)} ABNs added · {n(progress.totals.items_unmatched)} unmatched · {n(progress.totals.items_ambiguous)} ambiguous ·{" "}
            {n(progress.totals.items_invalid)} invalid · {n(progress.totals.candidates_created)} possible duplicates to review
          </p>
        </div>
      ) : null}
    </div>
  );
}
