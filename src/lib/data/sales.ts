import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { QueryError } from "@/lib/data/queries";

/**
 * Read queries for the Sales tabs that the order-flow module does not cover:
 * businesses for the personal order link, and new negative reviews. They run
 * with the caller's session; row-level security decides what is visible.
 */

function check<T>(source: string, result: { data: T | null; error: { code?: string; message: string } | null }): T {
  if (result.error) throw new QueryError(source, result.error.code, result.error.message);
  return result.data as T;
}

const businessSchema = z.object({
  id: z.uuid(),
  display_name: z.string(),
  suburb: z.string().nullable(),
  state: z.string().nullable(),
  industry_key: z.string().nullable(),
});

export interface LinkBusiness {
  id: string;
  name: string;
  location: string;
  industry_key: string | null;
  /** The opportunity's status when the business is a lead. */
  lead_status: string | null;
}

/** PostgREST `ilike` pattern for a name search: wildcards and filter syntax in the input are escaped. */
function namePattern(q: string): string {
  return `%${q.replace(/[\\%_]/g, (c) => `\\${c}`).replace(/[,()]/g, " ")}%`;
}

/**
 * Businesses for the order link tab: a name search across all businesses, or
 * (with no search) the qualified leads, which are the ones offers go to.
 */
export async function fetchOrderLinkBusinesses(client: SupabaseClient, orgId: string, q: string): Promise<LinkBusiness[]> {
  const text = q.trim().slice(0, 100);
  if (text.length >= 2) {
    const rows = check(
      "businesses",
      await client
        .from("businesses")
        .select("id, display_name, suburb, state, industry_key, opportunity:opportunities(status)")
        .eq("organisation_id", orgId)
        .neq("status", "merged")
        .ilike("display_name", namePattern(text))
        .order("display_name")
        .limit(50),
    );
    return z
      .array(businessSchema.extend({ opportunity: z.union([z.object({ status: z.string() }), z.array(z.object({ status: z.string() }))]).nullable() }))
      .parse(rows)
      .map((b) => {
        const opp = Array.isArray(b.opportunity) ? (b.opportunity[0] ?? null) : b.opportunity;
        return {
          id: b.id,
          name: b.display_name,
          location: [b.suburb, b.state].filter(Boolean).join(" "),
          industry_key: b.industry_key,
          lead_status: opp?.status ?? null,
        };
      });
  }
  const rows = check(
    "opportunities",
    await client
      .from("opportunities")
      .select("status, qualified_at, business:businesses(id, display_name, suburb, state, industry_key)")
      .eq("organisation_id", orgId)
      .eq("status", "qualified")
      .order("qualified_at", { ascending: false })
      .limit(200),
  );
  return z
    .array(z.object({ status: z.string(), qualified_at: z.string().nullable(), business: businessSchema.nullable() }))
    .parse(rows)
    .flatMap((o) =>
      o.business
        ? [
            {
              id: o.business.id,
              name: o.business.display_name,
              location: [o.business.suburb, o.business.state].filter(Boolean).join(" "),
              industry_key: o.business.industry_key,
              lead_status: o.status,
            },
          ]
        : [],
    );
}

export const NEW_REVIEW_DAYS = 30;

const newReviewSchema = z.object({
  id: z.uuid(),
  business_id: z.uuid(),
  rating: z.number().int(),
  published_at: z.string(),
  first_seen_at: z.string(),
  author_label: z.string().nullable(),
  last_observation: z.string(),
  is_synthetic: z.boolean(),
  business: z.object({ display_name: z.string(), suburb: z.string().nullable(), state: z.string().nullable() }).nullable(),
  assessment: z
    .object({
      classification: z.string(),
      eligibility: z.string(),
      verified_classification: z.string().nullable(),
      verification_status: z.string(),
    })
    .nullable(),
});

export interface NewReviewRow {
  id: string;
  business_id: string;
  business_name: string;
  business_location: string;
  rating: number;
  published_at: string;
  first_seen_at: string;
  author_label: string | null;
  still_online: boolean;
  is_synthetic: boolean;
  classification: string | null;
  eligibility: string | null;
  verified: boolean;
}

/** 1–3 star reviews published in the last `days` days, newest first (review_cache, retained reviews only). */
export async function fetchNewNegativeReviews(client: SupabaseClient, orgId: string, since: string): Promise<NewReviewRow[]> {
  const rows = check(
    "review_cache",
    await client
      .from("review_cache")
      .select(
        "id, business_id, rating, published_at, first_seen_at, author_label, last_observation, is_synthetic, business:businesses(display_name, suburb, state), assessment:review_assessments!review_cache_current_assessment_fk(classification, eligibility, verified_classification, verification_status)",
      )
      .eq("organisation_id", orgId)
      .lte("rating", 3)
      .gte("published_at", since)
      .order("published_at", { ascending: false })
      .limit(1000),
  );
  return z
    .array(newReviewSchema)
    .parse(rows)
    .map((r) => ({
      id: r.id,
      business_id: r.business_id,
      business_name: r.business?.display_name ?? "Unknown business",
      business_location: [r.business?.suburb, r.business?.state].filter(Boolean).join(" "),
      rating: r.rating,
      published_at: r.published_at,
      first_seen_at: r.first_seen_at,
      author_label: r.author_label,
      still_online: r.last_observation === "returned",
      is_synthetic: r.is_synthetic,
      classification: r.assessment ? (r.assessment.verified_classification ?? r.assessment.classification) : null,
      eligibility: r.assessment?.eligibility ?? null,
      verified: r.assessment ? r.assessment.verification_status !== "unverified" : false,
    }));
}

/** Businesses that have ordered at least once (orders.read), for putting customers first. */
export async function fetchCustomerBusinessIds(client: SupabaseClient, orgId: string): Promise<Set<string>> {
  const rows = check(
    "review_orders",
    await client.from("review_orders").select("business_id").eq("organisation_id", orgId).neq("status", "cancelled").limit(5000),
  );
  return new Set(z.array(z.object({ business_id: z.uuid() })).parse(rows).map((r) => r.business_id));
}
