import { z } from "zod";

/**
 * Datasets staff may import (docs/COMPLIANCE.md §6). OpenStreetMap and the
 * ABN Bulk Extract are open licences that allow storage and reuse with
 * attribution. The Google Maps scrape has no licence and is stored by the
 * owner's decision of 2026-12-15 (docs/DATA_IMPORTS.md §9). The licence and
 * attribution are stored with each import and shown wherever imported data is.
 */
export const DATASET_KEYS = ["osm", "abr", "gmaps_scrape"] as const;
export type DatasetKey = (typeof DATASET_KEYS)[number];

/** The open datasets, imported with the open-data panel. */
export const OPEN_DATASET_KEYS = ["osm", "abr"] as const satisfies readonly DatasetKey[];
export type OpenDatasetKey = (typeof OPEN_DATASET_KEYS)[number];

export const DATASETS: Record<
  DatasetKey,
  { label: string; licence: string; attribution: string; sourceUrl: string; fileHint: string; creates: boolean }
> = {
  osm: {
    label: "OpenStreetMap",
    licence: "ODbL 1.0",
    attribution: "© OpenStreetMap contributors, available under the Open Database Licence (openstreetmap.org/copyright).",
    sourceUrl: "https://www.openstreetmap.org/copyright",
    fileHint: "Overpass JSON export (out center), .json",
    creates: true,
  },
  abr: {
    label: "ABN Bulk Extract",
    licence: "CC BY 3.0 AU",
    attribution: "Contains ABN Bulk Extract data from the Australian Business Register, licensed under CC BY 3.0 AU.",
    sourceUrl: "https://data.gov.au/data/dataset/abn-bulk-extract",
    fileHint: "NDJSON from scripts/data/abr-to-ndjson.mts, .ndjson",
    creates: false,
  },
  gmaps_scrape: {
    label: "Google Maps scrape",
    licence: "None (scraped)",
    attribution:
      "Google Maps listings and reviews collected by scraping (scrape.ly). Not licensed: Google's terms do not permit scraping or storing this content. Stored by owner decision of 2026-12-15 for the Perth proof of concept.",
    sourceUrl: "https://www.google.com/maps",
    fileHint: "The scrape.ly JSON exports: one of listings, one of reviews",
    creates: true,
  },
};

/** How long the Google Maps scrape is kept (the owner's choice, the system maximum). */
export const GMAPS_SCRAPE_RETENTION_DAYS = 3650;

/** Rows sent to import_business_batch for OpenStreetMap (matches private.ingest_business input). */
export const osmImportItemSchema = z.object({
  provider_business_id: z.string().regex(/^osm:(node|way|relation)\/\d{1,15}$/),
  name: z.string().min(1).max(200),
  street: z.string().max(200).nullable(),
  suburb: z.string().max(120).nullable(),
  state: z.string().regex(/^(NSW|VIC|QLD|WA|SA|TAS|ACT|NT)$/),
  postcode: z.string().regex(/^\d{4}$/).nullable(),
  phone: z.string().max(40).nullable(),
  website: z.string().max(300).nullable(),
  categories: z.array(z.string().max(80)).max(20),
  industry_key: z.string().nullable(),
  latitude: z.number().min(-90).max(90).nullable(),
  longitude: z.number().min(-180).max(180).nullable(),
});
export type OsmImportItem = z.infer<typeof osmImportItemSchema>;

/** Rows for the ABN Bulk Extract: an entity's ABN, registered names and postcode (no personal names). */
export const abrImportItemSchema = z.object({
  abn: z.string().regex(/^\d{11}$/),
  acn: z.string().regex(/^\d{9}$/).nullable(),
  names: z.array(z.string().min(1).max(200)).min(1).max(10),
  state: z.string().regex(/^(NSW|VIC|QLD|WA|SA|TAS|ACT|NT)$/),
  postcode: z.string().regex(/^\d{4}$/),
});
export type AbrImportItem = z.infer<typeof abrImportItemSchema>;

/** A Google Maps listing for import_scraped_listings (matches private.ingest_business input). */
export const scrapedListingItemSchema = z.object({
  /** The Google place ID, which is also the listing's ID at this source. */
  provider_business_id: z.string().regex(/^[A-Za-z0-9_-]{10,300}$/),
  name: z.string().min(1).max(200),
  street: z.string().max(200).nullable(),
  suburb: z.string().max(120).nullable(),
  state: z.string().regex(/^(NSW|VIC|QLD|WA|SA|TAS|ACT|NT)$/),
  postcode: z.string().regex(/^\d{4}$/).nullable(),
  phone: z.string().max(40).nullable(),
  website: z.string().max(300).nullable(),
  categories: z.array(z.string().max(80)).max(20),
  industry_key: z.string().nullable(),
  latitude: z.number().min(-90).max(90).nullable(),
  longitude: z.number().min(-180).max(180).nullable(),
  rating: z.number().min(1).max(5).nullable(),
  review_count: z.number().int().min(0).nullable(),
});
export type ScrapedListingItem = z.infer<typeof scrapedListingItemSchema>;

/** A Google Maps review for import_scraped_reviews. The reviewer's name is kept (owner's choice); nothing else about them. */
export const scrapedReviewItemSchema = z.object({
  place_id: z.string().regex(/^[A-Za-z0-9_-]{10,300}$/),
  provider_review_id: z.string().regex(/^[A-Za-z0-9_-]{1,300}$/),
  rating: z.number().int().min(1).max(5),
  text: z.string().max(5000).nullable(),
  author_label: z.string().max(120).nullable(),
  published_at: z.iso.datetime({ offset: true }),
});
export type ScrapedReviewItem = z.infer<typeof scrapedReviewItemSchema>;

/** Largest batch import_business_batch, import_scraped_listings and import_scraped_reviews accept. */
export const IMPORT_BATCH_SIZE = 250;

/**
 * Batch sizes the Google Maps scrape import sends. Each listing runs the full
 * business matcher, and a signed-in request must finish within the hosted
 * database's 8-second statement timeout, so batches stay well below the limit.
 */
export const SCRAPE_LISTING_BATCH_SIZE = 50;
export const SCRAPE_REVIEW_BATCH_SIZE = 100;
