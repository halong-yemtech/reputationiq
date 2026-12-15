import { abrImportItemSchema, type AbrImportItem } from "./datasets";

/**
 * ABN Bulk Extract records -> import rows. Pure, so the same code runs in the
 * converter script (scripts/data/abr-to-ndjson.mts) and in tests.
 *
 * Kept: active ABNs, the ACN, non-individual legal names and registered
 * business, trading and other names, state and postcode. Dropped: every
 * individual's name (sole traders, partners), addresses beyond the
 * postcode, GST and DGR details. A sole trader with no registered business
 * name produces no row at all.
 */

export interface AbrRecord {
  abn: string | null;
  status: string | null;
  entityTypeInd: string | null;
  asicNumber: string | null;
  /** Non-individual names only (MainEntity and OtherEntity). */
  names: string[];
  state: string | null;
  postcode: string | null;
}

const decode = (s: string) =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
    .trim();

/** Reads one <ABR>...</ABR> element. Tolerant of attribute order and whitespace. */
export function parseAbrElement(xml: string): AbrRecord {
  const abn = /<ABN\b([^>]*)>\s*(\d{11})\s*<\/ABN>/.exec(xml);
  const status = abn ? /status="([A-Z]+)"/.exec(abn[1]!)?.[1] ?? null : null;
  const names: string[] = [];
  for (const m of xml.matchAll(/<NonIndividualNameText>([^<]{1,300})<\/NonIndividualNameText>/g)) {
    const name = decode(m[1]!);
    if (name && !names.includes(name)) names.push(name);
  }
  // Address of the main or legal entity: state and postcode only.
  const address = /<BusinessAddress>[\s\S]*?<\/BusinessAddress>/.exec(xml)?.[0] ?? "";
  return {
    abn: abn?.[2] ?? null,
    status,
    entityTypeInd: /<EntityTypeInd>([A-Z]{2,4})<\/EntityTypeInd>/.exec(xml)?.[1] ?? null,
    asicNumber: /<ASICNumber\b[^>]*>(\d{9})<\/ASICNumber>/.exec(xml)?.[1] ?? null,
    names: names.slice(0, 10),
    state: /<State>([A-Z]{2,3})<\/State>/.exec(address)?.[1] ?? null,
    postcode: /<Postcode>(\d{4})<\/Postcode>/.exec(address)?.[1] ?? null,
  };
}

export interface AbrFilter {
  state: string;
  postcodeFrom: string;
  postcodeTo: string;
}

export type AbrSkip = "inactive" | "no_business_name" | "outside_area" | "invalid";

export function abrRecordToItem(record: AbrRecord, filter: AbrFilter): AbrImportItem | AbrSkip {
  if (record.status !== "ACT") return "inactive";
  if (record.names.length === 0) return "no_business_name";
  if (record.state !== filter.state || !record.postcode || record.postcode < filter.postcodeFrom || record.postcode > filter.postcodeTo) {
    return "outside_area";
  }
  const parsed = abrImportItemSchema.safeParse({
    abn: record.abn,
    acn: record.asicNumber,
    names: record.names.map((n) => n.slice(0, 200)),
    state: record.state,
    postcode: record.postcode,
  });
  return parsed.success ? parsed.data : "invalid";
}

/** Parses NDJSON rows (the converter's output) for upload; invalid lines are counted, not sent. */
export function parseAbrNdjson(text: string): { items: AbrImportItem[]; read: number; invalid: number } {
  const items: AbrImportItem[] = [];
  let read = 0;
  let invalid = 0;
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    read += 1;
    try {
      const parsed = abrImportItemSchema.safeParse(JSON.parse(line));
      if (parsed.success) items.push(parsed.data);
      else invalid += 1;
    } catch {
      invalid += 1;
    }
  }
  return { items, read, invalid };
}
