"use server";

import { fail, ok, type ActionResult } from "@/lib/errors/action-result";
import { searchResultsSchema, type SearchResults } from "@/lib/data/queries";
import { getSession } from "@/server/auth/session";
import { callAsUser } from "./rpc";

/**
 * Global search for the command palette. The database checks which record
 * kinds the member may see and returns only those.
 */
export async function searchRecords(query: unknown): Promise<ActionResult<SearchResults>> {
  if (typeof query !== "string") return fail("Enter something to search for.");
  const text = query.trim().slice(0, 100);
  const orgId = (await getSession())?.active?.organisation_id;
  if (!orgId) return fail("Your session has expired. Please sign in again.");
  const result = await callAsUser<unknown>("search_records", { p_organisation_id: orgId, p_query: text, p_limit: 6 });
  if (!result.ok) return result;
  const parsed = searchResultsSchema.safeParse(result.data);
  return parsed.success ? ok(parsed.data) : fail("Search returned an unexpected result. Try again.");
}
