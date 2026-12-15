"use server";

import { refresh } from "next/cache";
import { fail, type ActionResult } from "@/lib/errors/action-result";
import {
  fieldErrors,
  finishBusinessImportSchema,
  importBusinessBatchSchema,
  requestPlaceLinkSchema,
  requestPlaceLinksSchema,
  resolvePlaceLinkSchema,
  startBusinessImportSchema,
} from "@/lib/validation/schemas";
import { callAsUser } from "./rpc";

/*
 * Open-data imports (businesses.manage) and Google place links. The file is
 * parsed in the browser; only mapped rows arrive here, in batches of at most
 * 250, and the database validates every row again.
 */

export async function startBusinessImport(input: unknown): Promise<ActionResult<{ import_id: string; attribution: string }>> {
  const parsed = startBusinessImportSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const v = parsed.data;
  return callAsUser("start_business_import", {
    p_organisation_id: v.organisationId,
    p_dataset: v.dataset,
    p_region_label: v.regionLabel,
    p_file_name: v.fileName || null,
    p_is_synthetic: v.isSynthetic,
  });
}

export interface ImportBatchResult {
  seq: number;
  items: number;
  businesses_created: number;
  businesses_matched: number;
  businesses_enriched: number;
  candidates_created: number;
  items_unmatched: number;
  items_ambiguous: number;
  items_invalid: number;
  duplicate: boolean;
}

export async function importBusinessBatch(input: unknown): Promise<ActionResult<ImportBatchResult>> {
  const parsed = importBusinessBatchSchema.safeParse(input);
  if (!parsed.success) return fail("The batch was not valid.");
  return callAsUser("import_business_batch", {
    p_import_id: parsed.data.importId,
    p_seq: parsed.data.seq,
    p_items: parsed.data.items,
  });
}

/*
 * Google Maps scrape (businesses.manage and providers.manage; reviews also
 * reviews.analyse). Owner decision of 2026-12-15, docs/DATA_IMPORTS.md §9.
 * Listing batches come first, then review batches, numbered on from them.
 */
export interface ScrapedListingsBatchResult {
  seq: number;
  items: number;
  businesses_created: number;
  businesses_matched: number;
  candidates_created: number;
  items_invalid: number;
  duplicate: boolean;
}

export async function importScrapedListings(input: unknown): Promise<ActionResult<ScrapedListingsBatchResult>> {
  const parsed = importBusinessBatchSchema.safeParse(input);
  if (!parsed.success) return fail("The batch was not valid.");
  return callAsUser("import_scraped_listings", {
    p_import_id: parsed.data.importId,
    p_seq: parsed.data.seq,
    p_items: parsed.data.items,
  });
}

export interface ScrapedReviewsBatchResult {
  seq: number;
  items: number;
  reviews_stored: number;
  reviews_new: number;
  reviews_changed: number;
  reviews_no_business: number;
  reviews_busy: number;
  reviews_repeated: number;
  reviews_invalid: number;
  duplicate: boolean;
}

export async function importScrapedReviews(input: unknown): Promise<ActionResult<ScrapedReviewsBatchResult>> {
  const parsed = importBusinessBatchSchema.safeParse(input);
  if (!parsed.success) return fail("The batch was not valid.");
  return callAsUser("import_scraped_reviews", {
    p_import_id: parsed.data.importId,
    p_seq: parsed.data.seq,
    p_items: parsed.data.items,
  });
}

export async function finishBusinessImport(input: unknown): Promise<ActionResult<{ import_id: string; status: string }>> {
  const parsed = finishBusinessImportSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const result = await callAsUser<{ import_id: string; status: string }>("finish_business_import", {
    p_import_id: parsed.data.importId,
    p_status: parsed.data.status,
    p_reason: parsed.data.reason || null,
  });
  if (result.ok) refresh();
  return result;
}

export interface PlaceLinksRequestResult {
  considered: number;
  queued: number;
  already_queued: number;
  already_linked: number;
  not_eligible: number;
  provider_key: string;
}

export async function requestPlaceLinks(input: unknown): Promise<ActionResult<PlaceLinksRequestResult>> {
  const parsed = requestPlaceLinksSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const v = parsed.data;
  const result = await callAsUser<PlaceLinksRequestResult>("request_place_links", {
    p_organisation_id: v.organisationId,
    p_filters: {
      state: v.state ?? null,
      industry_key: v.industryKey ?? null,
      postcode_from: v.postcodeFrom || null,
      postcode_to: v.postcodeTo || null,
      synthetic: v.synthetic,
      retry_unmatched: v.retryUnmatched,
    },
    p_limit: v.limit,
  });
  if (result.ok) refresh();
  return result;
}

export async function requestPlaceLink(input: unknown): Promise<ActionResult<{ outcome: string }>> {
  const parsed = requestPlaceLinkSchema.safeParse(input);
  if (!parsed.success) return fail("The request was not valid.");
  const result = await callAsUser<{ outcome: string }>("request_place_link", {
    p_business_id: parsed.data.businessId,
    p_relink: parsed.data.relink,
  });
  if (result.ok) refresh();
  return result;
}

export async function resolvePlaceLink(input: unknown): Promise<ActionResult<{ status: string }>> {
  const parsed = resolvePlaceLinkSchema.safeParse(input);
  if (!parsed.success) return fail("Check the highlighted fields.", fieldErrors(parsed.error));
  const result = await callAsUser<{ status: string }>("resolve_place_link", {
    p_business_id: parsed.data.businessId,
    p_decision: parsed.data.decision,
    p_note: parsed.data.note || null,
  });
  if (result.ok) refresh();
  return result;
}
