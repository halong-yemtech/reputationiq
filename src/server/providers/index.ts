import "server-only";
import { registerLiveAdapter } from "@/lib/providers/registry";
import { createGoogleAggregateAdapter, createGooglePlacesAdapter } from "./google-places";

/**
 * Installs the reviewed live adapters. Importing this module only makes an
 * adapter available: a live call still needs the organisation in live mode,
 * LIVE_SIDE_EFFECTS_ENABLED=true, an owner-approved destination host, an
 * approved HTTP configuration for that host with a credential, and the
 * capability enabled with the use permitted. Imported by the worker route and
 * the live-listing action only.
 */
registerLiveAdapter("places.googleapis.com", createGooglePlacesAdapter);
registerLiveAdapter("areainsights.googleapis.com", createGoogleAggregateAdapter);

export {};
