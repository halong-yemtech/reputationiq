import { z } from "zod";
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
 *   kind "http", live           -> the live adapter registered for the
 *                                  configuration's host, if any; otherwise
 *                                  fails closed
 *
 * Live adapters are registered only by server code (src/server/providers),
 * after the provider was chosen, its terms reviewed and its use approved
 * (spec §4, §41). They must make requests through
 * src/server/http/safe-fetch.ts. With nothing registered, live calls fail.
 */

/** The credential a live adapter receives for one pending request (public.provider_live_credential). */
export const providerCredentialSchema = z.object({
  secret: z.string().min(1),
  auth_type: z.string(),
  auth_param_name: z.string().nullable(),
});
export type ProviderCredential = z.infer<typeof providerCredentialSchema>;

export interface LiveAdapterContext {
  runtime: ProviderRuntime;
  /** The configuration's host: the only destination the adapter may call. */
  host: string;
  /** Fetches the credential for the pending request; only works in live mode. */
  credential: () => Promise<ProviderCredential>;
}

export type LiveAdapterFactory = (ctx: LiveAdapterContext) => BusinessDataProvider;

export interface LiveResolveOptions {
  credential: () => Promise<ProviderCredential>;
}

const liveAdapters = new Map<string, LiveAdapterFactory>();

/** Registers the adapter for an API host (server-only callers). */
export function registerLiveAdapter(host: string, factory: LiveAdapterFactory): void {
  if (!/^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host)) {
    throw new Error(`Invalid adapter host "${host}".`);
  }
  liveAdapters.set(host, factory);
}

export function liveAdapterHosts(): string[] {
  return [...liveAdapters.keys()];
}

export type ProviderResolver = (runtime: ProviderRuntime, mode: ExecutionMode, live?: LiveResolveOptions) => BusinessDataProvider;

export const resolveBusinessDataProvider: ProviderResolver = (runtime, mode, live) => {
  if (runtime.kind === "mock") return new MockBusinessDataProvider(runtime.key, runtime.mock_settings);
  if (mode === "simulation") return new MockBusinessDataProvider(runtime.key, {});
  let host: string | null = null;
  try {
    host = runtime.base_url ? new URL(runtime.base_url).hostname : null;
  } catch {
    host = null;
  }
  const factory = host ? liveAdapters.get(host) : undefined;
  if (!host || !factory || !live) {
    throw new ProviderError(
      "not_supported",
      `No live adapter is installed for "${runtime.name}". Live provider calls need an approved, reviewed adapter.`,
    );
  }
  return factory({ runtime, host, credential: live.credential });
};
