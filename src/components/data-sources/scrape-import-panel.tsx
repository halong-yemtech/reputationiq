"use client";

import { SquareIcon, TriangleAlertIcon, UploadIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AU_STATES } from "@/lib/discovery/reference";
import { DATASETS, GMAPS_SCRAPE_RETENTION_DAYS, SCRAPE_LISTING_BATCH_SIZE, SCRAPE_REVIEW_BATCH_SIZE } from "@/lib/imports/datasets";
import {
  convertScrapedListings,
  convertScrapedReviews,
  type ScrapedListingConversion,
  type ScrapedReviewConversion,
} from "@/lib/imports/gmaps-scrape";
import { finishBusinessImport, importScrapedListings, importScrapedReviews, startBusinessImport } from "@/server/actions/data-sources";

const MAX_FILE_BYTES = 200 * 1024 * 1024;

const n = (v: number) => v.toLocaleString("en-AU");

interface Loaded<T> {
  fileName: string;
  result: T;
}

interface Totals {
  businesses_created: number;
  businesses_matched: number;
  candidates_created: number;
  items_invalid: number;
  reviews_stored: number;
  reviews_new: number;
  reviews_skipped: number;
}

interface Progress {
  listingsSent: number;
  listingsTotal: number;
  reviewsSent: number;
  reviewsTotal: number;
  totals: Totals;
  done: boolean;
  status?: string;
}

const EMPTY_TOTALS: Totals = {
  businesses_created: 0,
  businesses_matched: 0,
  candidates_created: 0,
  items_invalid: 0,
  reviews_stored: 0,
  reviews_new: 0,
  reviews_skipped: 0,
};

const skippedText = (skipped: Record<string, number>) =>
  Object.entries(skipped)
    .filter(([, v]) => v > 0)
    .map(([k, v]) => `${n(v)} ${k.replace(/_/g, " ")}`)
    .join(", ") || "none";

async function readJson(file: File): Promise<unknown> {
  if (file.size > MAX_FILE_BYTES) throw new Error("The file is larger than 200 MB.");
  try {
    return JSON.parse(await file.text());
  } catch {
    throw new Error(`${file.name} is not a JSON file.`);
  }
}

/**
 * Imports the Google Maps scrape (owner decision of 2026-12-15): a listings
 * file and, optionally, a reviews file exported from scrape.ly. Both are read
 * and converted here, in the browser; only the mapped rows are uploaded, in
 * batches. Listings go first so every review finds its business.
 */
export function ScrapeImportPanel({ organisationId, canStoreReviews }: { organisationId: string; canStoreReviews: boolean }) {
  const router = useRouter();
  const [region, setRegion] = useState("Perth");
  const [state, setState] = useState("WA");
  const [listings, setListings] = useState<Loaded<ScrapedListingConversion> | null>(null);
  const [reviews, setReviews] = useState<Loaded<ScrapedReviewConversion> | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [reading, setReading] = useState(false);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<Progress | null>(null);
  const stop = useRef(false);
  const listingsInput = useRef<HTMLInputElement>(null);
  const reviewsInput = useRef<HTMLInputElement>(null);

  // The state fills listings that have none, so changing it means reading the files again.
  const changeState = (value: string) => {
    setState(value);
    setListings(null);
    setReviews(null);
    setProgress(null);
    if (listingsInput.current) listingsInput.current.value = "";
    if (reviewsInput.current) reviewsInput.current.value = "";
  };

  const readListings = async (file: File | undefined) => {
    setListings(null);
    setReviews(null);
    setProgress(null);
    if (reviewsInput.current) reviewsInput.current.value = "";
    if (!file) return;
    setReading(true);
    try {
      const result = convertScrapedListings(await readJson(file), { defaultState: state });
      if (result.read === 0) toast.error("No listings found. Choose the scrape.ly listings export (a JSON array).");
      setListings({ fileName: file.name, result });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "The file could not be read.");
    } finally {
      setReading(false);
    }
  };

  const readReviews = async (file: File | undefined) => {
    setReviews(null);
    setProgress(null);
    if (!file || !listings) return;
    setReading(true);
    try {
      const ids = new Set(listings.result.items.map((i) => i.provider_business_id));
      const result = convertScrapedReviews(await readJson(file), ids);
      if (result.read === 0) toast.error("No reviews found. Choose the scrape.ly reviews export (a JSON array).");
      setReviews({ fileName: file.name, result });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "The file could not be read.");
    } finally {
      setReading(false);
    }
  };

  const run = async () => {
    if (!listings || listings.result.items.length === 0) return;
    stop.current = false;
    setRunning(true);
    const fileName = [listings.fileName, reviews?.fileName].filter(Boolean).join(" + ").slice(0, 200);
    const started = await startBusinessImport({ organisationId, dataset: "gmaps_scrape", regionLabel: region, fileName, isSynthetic: false });
    if (!started.ok) {
      toast.error(started.error);
      setRunning(false);
      return;
    }
    const importId = started.data.import_id;
    const listingItems = listings.result.items;
    const reviewItems = reviews?.result.items ?? [];
    const totals = { ...EMPTY_TOTALS };
    const report = (listingsSent: number, reviewsSent: number) =>
      setProgress({
        listingsSent,
        listingsTotal: listingItems.length,
        reviewsSent,
        reviewsTotal: reviewItems.length,
        totals: { ...totals },
        done: false,
      });
    report(0, 0);

    let failure: string | null = null;
    let seq = 1;
    for (let i = 0; i < listingItems.length && !failure; i += SCRAPE_LISTING_BATCH_SIZE, seq += 1) {
      if (stop.current) break;
      const batch = listingItems.slice(i, i + SCRAPE_LISTING_BATCH_SIZE);
      let res = await importScrapedListings({ importId, seq, items: batch });
      // One retry: a repeated batch is recognised by its number and not applied twice.
      if (!res.ok) res = await importScrapedListings({ importId, seq, items: batch });
      if (!res.ok) {
        failure = res.error;
        break;
      }
      totals.businesses_created += res.data.businesses_created;
      totals.businesses_matched += res.data.businesses_matched;
      totals.candidates_created += res.data.candidates_created;
      totals.items_invalid += res.data.items_invalid;
      report(Math.min(listingItems.length, i + batch.length), 0);
    }
    for (let i = 0; i < reviewItems.length && !failure; i += SCRAPE_REVIEW_BATCH_SIZE, seq += 1) {
      if (stop.current) break;
      const batch = reviewItems.slice(i, i + SCRAPE_REVIEW_BATCH_SIZE);
      let res = await importScrapedReviews({ importId, seq, items: batch });
      if (!res.ok) res = await importScrapedReviews({ importId, seq, items: batch });
      if (!res.ok) {
        failure = res.error;
        break;
      }
      const d = res.data;
      totals.reviews_stored += d.reviews_stored;
      totals.reviews_new += d.reviews_new;
      totals.reviews_skipped += d.reviews_no_business + d.reviews_busy + d.reviews_repeated + d.reviews_invalid;
      report(listingItems.length, Math.min(reviewItems.length, i + batch.length));
    }

    const status = failure ? "failed" : stop.current ? "cancelled" : "completed";
    const finished = await finishBusinessImport({
      importId,
      status,
      reason: failure ? failure.slice(0, 450) : stop.current ? "Stopped by the user during upload." : "",
    });
    if (!finished.ok) toast.error(finished.error);
    setProgress((p) => (p ? { ...p, totals: { ...totals }, done: true, status } : p));
    setRunning(false);
    if (status === "completed") {
      toast.success(`Import complete: ${n(totals.businesses_created)} new businesses, ${n(totals.reviews_stored)} reviews stored.`);
    } else if (failure) toast.error(`Import stopped: ${failure}`);
    router.refresh();
  };

  const ready = listings !== null && listings.result.items.length > 0;
  return (
    <div className="space-y-4">
      <Alert>
        <TriangleAlertIcon className="text-warning" />
        <AlertTitle>Scraped data with no licence</AlertTitle>
        <AlertDescription>
          These listings and reviews were collected from Google Maps by scraping. Google&apos;s terms do not permit scraping or storing
          them; they are stored because the owner decided so on 2026-12-15, for the Perth proof of concept. They are kept for{" "}
          {Math.round(GMAPS_SCRAPE_RETENTION_DAYS / 365)} years with each reviewer&apos;s name. Their permitted uses are discovery, display
          and analysis, not outreach. Use them for this proof of concept only.
        </AlertDescription>
      </Alert>

      <div className="grid gap-4 md:grid-cols-4">
        <Field>
          <FieldLabel htmlFor="scrape-region">Region</FieldLabel>
          <Input id="scrape-region" value={region} maxLength={80} onChange={(e) => setRegion(e.target.value)} disabled={running} />
        </Field>
        <Field>
          <FieldLabel htmlFor="scrape-state">State when a listing has none</FieldLabel>
          <Select value={state} onValueChange={changeState} disabled={running}>
            <SelectTrigger id="scrape-state" className="w-full">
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
          <FieldLabel htmlFor="scrape-listings">Listings file</FieldLabel>
          <Input
            ref={listingsInput}
            id="scrape-listings"
            type="file"
            accept=".json,application/json"
            onChange={(e) => void readListings(e.target.files?.[0])}
            disabled={running}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="scrape-reviews">Reviews file (optional)</FieldLabel>
          <Input
            ref={reviewsInput}
            id="scrape-reviews"
            type="file"
            accept=".json,application/json"
            onChange={(e) => void readReviews(e.target.files?.[0])}
            disabled={running || !listings || !canStoreReviews}
          />
        </Field>
      </div>
      <FieldDescription>
        {DATASETS.gmaps_scrape.fileHint}. Choose the listings first. Listings are matched to businesses already on record, or added;
        reviews are stored with their business and assessed by the rules assessor.
        {canStoreReviews ? null : " Storing reviews also needs the Analyse reviews permission."}
      </FieldDescription>

      {reading ? <p className="text-sm text-foreground-light">Reading the file…</p> : null}
      {listings ? (
        <div className="space-y-3 rounded-md border bg-surface-75 p-3 text-sm">
          <div>
            <p className="font-medium text-foreground">
              {n(listings.result.items.length)} listings ready from {n(listings.result.read)} records in {listings.fileName}
            </p>
            <p className="text-xs text-foreground-lighter">Skipped: {skippedText(listings.result.skipped)}.</p>
          </div>
          {reviews ? (
            <div>
              <p className="font-medium text-foreground">
                {n(reviews.result.items.length)} reviews of {n(reviews.result.businesses)} businesses ready from {n(reviews.result.read)}{" "}
                records in {reviews.fileName}
              </p>
              <p className="text-xs text-foreground-lighter">Skipped: {skippedText(reviews.result.skipped)}.</p>
            </div>
          ) : null}
          <Field orientation="horizontal" className="w-auto">
            <Checkbox
              id="scrape-acknowledge"
              checked={acknowledged}
              onCheckedChange={(v) => setAcknowledged(v === true)}
              disabled={running}
            />
            <FieldLabel htmlFor="scrape-acknowledge">
              I understand this data is not licensed and is stored by the owner&apos;s decision
            </FieldLabel>
          </Field>
          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={() => void run()} disabled={running || !ready || !acknowledged || !region.trim()}>
              <UploadIcon />{" "}
              {running
                ? "Importing…"
                : `Import ${n(listings.result.items.length)} listings${reviews ? ` and ${n(reviews.result.items.length)} reviews` : ""}`}
            </Button>
            {running ? (
              <Button variant="outline" onClick={() => (stop.current = true)}>
                <SquareIcon /> Stop
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      {progress ? (
        <div className="space-y-1.5" aria-live="polite">
          <div
            className="h-2 overflow-hidden rounded-full bg-surface-200"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={progress.listingsTotal + progress.reviewsTotal}
            aria-valuenow={progress.listingsSent + progress.reviewsSent}
          >
            <div
              className="h-full bg-brand-button transition-[width]"
              style={{
                width: `${
                  progress.listingsTotal + progress.reviewsTotal
                    ? ((progress.listingsSent + progress.reviewsSent) / (progress.listingsTotal + progress.reviewsTotal)) * 100
                    : 0
                }%`,
              }}
            />
          </div>
          <p className="text-xs text-foreground-light">
            {progress.done ? `${progress.status === "completed" ? "Finished" : progress.status === "cancelled" ? "Stopped" : "Failed"}: ` : ""}
            {n(progress.listingsSent)} of {n(progress.listingsTotal)} listings sent · {n(progress.totals.businesses_created)} new ·{" "}
            {n(progress.totals.businesses_matched)} matched · {n(progress.totals.items_invalid)} invalid ·{" "}
            {n(progress.totals.candidates_created)} possible duplicates to review · {n(progress.reviewsSent)} of {n(progress.reviewsTotal)}{" "}
            reviews sent · {n(progress.totals.reviews_stored)} stored ({n(progress.totals.reviews_new)} new) ·{" "}
            {n(progress.totals.reviews_skipped)} skipped
          </p>
        </div>
      ) : null}
    </div>
  );
}
