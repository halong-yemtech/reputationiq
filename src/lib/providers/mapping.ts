import { normalisedBusinessSchema, type NormalisedBusiness } from "./types";

/**
 * Response mapping for configurable providers: target field -> restricted
 * path such as "$.results[*]" or "$.address.postcode". The grammar is the one
 * private.validate_response_mapping() accepts. Paths are interpreted, never
 * evaluated as code, and only these field names can be produced.
 *
 * Item fields are resolved relative to each item matched by `items`
 * ("$" is the item itself).
 */
export const MAPPABLE_FIELDS = [
  "items", "next_page", "total", "provider_business_id", "name", "street", "suburb", "state", "postcode",
  "phone", "website", "categories", "abn", "acn", "place_id", "rating", "review_count", "latitude", "longitude",
] as const;
export type MappableField = (typeof MAPPABLE_FIELDS)[number];
export type ResponseMapping = Partial<Record<MappableField, string>>;

export const MAPPING_PATH = /^\$(\.[A-Za-z_][A-Za-z0-9_]*|\[[0-9]{1,4}\]|\[\*\])*$/;

type Segment = { kind: "key"; key: string } | { kind: "index"; index: number } | { kind: "all" };

export function parsePath(path: string): Segment[] {
  if (path.length > 200 || !MAPPING_PATH.test(path)) {
    throw new Error(`"${path}" is not a supported path. Use forms like $.results[*] or $.address.postcode.`);
  }
  const segments: Segment[] = [];
  const re = /\.([A-Za-z_][A-Za-z0-9_]*)|\[([0-9]{1,4})\]|\[\*\]/g;
  for (const m of path.slice(1).matchAll(re)) {
    if (m[1] !== undefined) segments.push({ kind: "key", key: m[1] });
    else if (m[2] !== undefined) segments.push({ kind: "index", index: Number(m[2]) });
    else segments.push({ kind: "all" });
  }
  return segments;
}

/** All values the path selects (wildcards fan out). Own properties only. */
export function selectPath(value: unknown, path: string): unknown[] {
  let current: unknown[] = [value];
  for (const seg of parsePath(path)) {
    const next: unknown[] = [];
    for (const v of current) {
      if (seg.kind === "key") {
        if (v !== null && typeof v === "object" && !Array.isArray(v) && Object.hasOwn(v, seg.key)) {
          next.push((v as Record<string, unknown>)[seg.key]);
        }
      } else if (seg.kind === "index") {
        if (Array.isArray(v) && seg.index < v.length) next.push(v[seg.index]);
      } else if (Array.isArray(v)) {
        next.push(...v);
      }
    }
    current = next;
  }
  return current;
}

function first(value: unknown, path: string | undefined): unknown {
  if (!path) return undefined;
  return selectPath(value, path)[0];
}

function asText(v: unknown): string | null {
  if (typeof v === "string") return v.trim() || null;
  if (typeof v === "number" && Number.isFinite(v)) return String(v);
  return null;
}

function asNumber(v: unknown): number | null {
  if (typeof v === "number" && Number.isFinite(v)) return v;
  if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  return null;
}

export interface MappedPage {
  items: NormalisedBusiness[];
  rejected: { index: number; reason: string }[];
  next_page: string | null;
  total: number | null;
}

/** Applies a mapping to a provider response body. Items that fail validation are reported, not kept. */
export function applyResponseMapping(body: unknown, mapping: ResponseMapping, isSynthetic: boolean): MappedPage {
  const rawItems = mapping.items ? selectPath(body, mapping.items) : [];
  const items: NormalisedBusiness[] = [];
  const rejected: MappedPage["rejected"] = [];
  rawItems.slice(0, 100).forEach((item, index) => {
    const categories = mapping.categories
      ? selectPath(item, mapping.categories).map(asText).filter((c): c is string => c !== null)
      : [];
    const reviewCount = asNumber(first(item, mapping.review_count));
    const candidate = {
      provider_business_id: asText(first(item, mapping.provider_business_id)),
      name: asText(first(item, mapping.name)),
      street: asText(first(item, mapping.street)),
      suburb: asText(first(item, mapping.suburb)),
      state: asText(first(item, mapping.state))?.toUpperCase() ?? null,
      postcode: asText(first(item, mapping.postcode)),
      phone: asText(first(item, mapping.phone)),
      website: asText(first(item, mapping.website)),
      categories: categories.slice(0, 20),
      abn: asText(first(item, mapping.abn)),
      acn: asText(first(item, mapping.acn)),
      place_id: asText(first(item, mapping.place_id)),
      rating: asNumber(first(item, mapping.rating)),
      review_count: reviewCount === null ? null : Math.max(0, Math.trunc(reviewCount)),
      latitude: asNumber(first(item, mapping.latitude)),
      longitude: asNumber(first(item, mapping.longitude)),
      is_synthetic: isSynthetic,
      completeness: "complete" as const,
    };
    const parsed = normalisedBusinessSchema.safeParse(candidate);
    if (parsed.success) items.push(parsed.data);
    else rejected.push({ index, reason: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") });
  });
  return {
    items,
    rejected,
    next_page: asText(first(body, mapping.next_page)),
    total: asNumber(first(body, mapping.total)),
  };
}

/** Validates a mapping object without a response (form feedback). */
export function mappingErrors(mapping: Record<string, unknown>): string[] {
  const errors: string[] = [];
  for (const [field, path] of Object.entries(mapping)) {
    if (!(MAPPABLE_FIELDS as readonly string[]).includes(field)) {
      errors.push(`"${field}" is not a field that can be mapped.`);
      continue;
    }
    if (typeof path !== "string") {
      errors.push(`The path for "${field}" must be text.`);
      continue;
    }
    try {
      parsePath(path);
    } catch (e) {
      errors.push(`${field}: ${(e as Error).message}`);
    }
  }
  return errors;
}
