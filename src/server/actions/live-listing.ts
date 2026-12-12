"use server";

import { z } from "zod";
import { fail, ok, type ActionResult } from "@/lib/errors/action-result";
import { outcomeForProviderError, ProviderError } from "@/lib/providers/errors";
import { providerCredentialSchema, resolveBusinessDataProvider } from "@/lib/providers/registry";
import { liveListingSchema, providerRuntimeSchema, type LiveListing } from "@/lib/providers/types";
import { deploymentLiveFlag, resolveExecutionMode } from "@/lib/safety/live-mode";
import { createAdminClient } from "@/lib/supabase/admin";
import { liveListingSchemaInput, placeLiveSchemaInput } from "@/lib/validation/schemas";
// Registers the reviewed live adapters (used only when the provider is live).
import "@/server/providers";
import { callAsUser } from "./rpc";

/*
 * A business's live listing (rating, review count, up to 5 reviews), fetched
 * when a person asks and returned straight to their browser. Nothing from it
 * is stored: the database records only that a call was made, its outcome and
 * its cost (provider_requests). Google requires the attribution returned
 * with it to be shown.
 */

const beginSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("wait"), message: z.string().nullish(), delay_seconds: z.number().int() }),
  z.object({
    action: z.literal("call"),
    request_id: z.number().int(),
    place_id: z.string(),
    // Null for a swept place that is not in the CRM.
    business: z.object({ name: z.string(), suburb: z.string().nullable(), postcode: z.string().nullable() }).nullable(),
    provider: providerRuntimeSchema,
    execution_mode: z.string().nullable(),
    is_synthetic: z.boolean(),
  }),
]);

/** Cap per call: a person is waiting. */
const LIVE_CALL_CAP_MS = 12_000;

export interface LiveListingResult {
  listing: LiveListing;
  provider: string;
  fetched_at: string;
}

export async function loadLiveListing(input: unknown): Promise<ActionResult<LiveListingResult>> {
  const parsed = liveListingSchemaInput.safeParse(input);
  if (!parsed.success) return fail("The request was not valid.");
  return runLiveListing(await callAsUser<unknown>("live_listing_begin", { p_business_id: parsed.data.businessId }));
}

/** The same, for a place found by a sweep (it need not be in the CRM). */
export async function loadPlaceLiveListing(input: unknown): Promise<ActionResult<LiveListingResult>> {
  const parsed = placeLiveSchemaInput.safeParse(input);
  if (!parsed.success) return fail("The request was not valid.");
  return runLiveListing(
    await callAsUser<unknown>("place_live_begin", {
      p_organisation_id: parsed.data.organisationId,
      p_place_id: parsed.data.placeId,
    }),
  );
}

async function runLiveListing(begun: ActionResult<unknown>): Promise<ActionResult<LiveListingResult>> {
  if (!begun.ok) return begun;
  const begin = beginSchema.safeParse(begun.data);
  if (!begin.success) return fail("The live listing could not be requested. Try again.");
  if (begin.data.action === "wait") {
    return fail(begin.data.message ?? `The provider is busy. Try again in ${begin.data.delay_seconds} seconds.`);
  }
  const call = begin.data;

  const finish = (outcome: string, items: number, latencyMs: number | null, error: string | null, httpStatus: number | null = null) =>
    callAsUser("live_listing_finish", {
      p_request_id: call.request_id,
      p_outcome: outcome,
      p_http_status: httpStatus,
      p_latency_ms: latencyMs,
      p_items: items,
      p_error: error,
    });

  const signal = AbortSignal.timeout(Math.min(call.provider.timeout_ms, LIVE_CALL_CAP_MS));
  try {
    const mode = resolveExecutionMode(call.execution_mode, deploymentLiveFlag()).mode;
    const adapter = resolveBusinessDataProvider(call.provider, mode, {
      // Live mode only: the service-only RPC releases the key for this
      // pending request; it refuses in simulation.
      credential: async () => {
        const { data, error } = await createAdminClient().rpc("provider_live_credential", { p_request_id: call.request_id });
        if (error) throw new ProviderError("unauthorised", "The provider credential could not be released.");
        return providerCredentialSchema.parse(data);
      },
    });
    const response = await adapter.getLiveListing(call.place_id, { signal, attempt: 1 });
    if (response.kind === "not_found") {
      await finish("not_found", 0, response.latencyMs, null);
      return fail("The provider no longer has this listing.");
    }
    if (response.kind === "pending") {
      await finish("invalid_response", 0, response.latencyMs, "Asynchronous answer");
      return fail("The provider did not answer in time. Try again.");
    }
    const listing = liveListingSchema.safeParse(response.data);
    if (!listing.success) {
      await finish("invalid_response", 0, response.latencyMs, "The listing did not have the expected shape.");
      return fail("The provider's answer could not be read.");
    }
    await finish("ok", listing.data.reviews.length, response.latencyMs, null);
    return ok({ listing: listing.data, provider: call.provider.name, fetched_at: new Date().toISOString() });
  } catch (error) {
    const providerError =
      error instanceof ProviderError
        ? error
        : signal.aborted
          ? new ProviderError("timeout", "The provider did not answer in time.")
          : new ProviderError("unavailable", "The provider call failed.");
    await finish(
      outcomeForProviderError(providerError.kind),
      0,
      providerError.options.latencyMs ?? null,
      providerError.message.slice(0, 500),
      providerError.options.httpStatus ?? null,
    );
    return fail(providerError.message);
  }
}
