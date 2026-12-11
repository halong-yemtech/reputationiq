import type { ExecutionMode } from "@/lib/safety/live-mode";
import { ProviderError } from "./errors";
import { MockBusinessDataProvider } from "./mock/provider";
import type { BusinessDataProvider, ProviderRuntime } from "./types";

/**
 * Chooses the adapter for a provider call.
 *
 *   kind "mock"                 -> MockBusinessDataProvider (always synthetic)
 *   kind "http", simulation     -> MockBusinessDataProvider standing in for it
 *                                  (synthetic data, the provider's own key)
 *   kind "http", live           -> no adapter is installed: fails closed
 *
 * A live adapter is added only when a real provider has been chosen, its
 * terms reviewed and its use approved (spec §4, §41). It must make requests
 * through src/server/http/safe-fetch.ts.
 */
export type ProviderResolver = (runtime: ProviderRuntime, mode: ExecutionMode) => BusinessDataProvider;

export const resolveBusinessDataProvider: ProviderResolver = (runtime, mode) => {
  if (runtime.kind === "mock") return new MockBusinessDataProvider(runtime.key, runtime.mock_settings);
  if (mode === "simulation") return new MockBusinessDataProvider(runtime.key, {});
  throw new ProviderError(
    "not_supported",
    `No live adapter is installed for "${runtime.name}". Live provider calls need an approved, reviewed adapter.`,
  );
};
