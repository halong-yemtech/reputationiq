import { z } from "zod";

/**
 * Open datasets staff may import (docs/COMPLIANCE.md §6). Both licences allow
 * storage and reuse with attribution; the attribution is stored with each
 * import and shown wherever imported data is.
 */
export const DATASET_KEYS = ["osm", "abr"] as const;
export type DatasetKey = (typeof DATASET_KEYS)[number];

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
};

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

/** Largest batch import_business_batch accepts. */
export const IMPORT_BATCH_SIZE = 250;
