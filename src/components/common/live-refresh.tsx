"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { useDebouncedCallback } from "@/hooks/use-debounced-callback";
import { useOrganisationEvents } from "@/hooks/use-organisation-events";

/**
 * Re-renders the current Server Component page when a domain event for one of
 * `entityTypes` arrives, and every `intervalMs` while `active` (polling is the
 * fallback when realtime is unavailable). Renders nothing.
 */
export function LiveRefresh({
  organisationId,
  entityTypes,
  active = true,
  intervalMs = 15_000,
}: {
  organisationId: string;
  entityTypes: readonly string[];
  active?: boolean;
  intervalMs?: number;
}) {
  const router = useRouter();
  const refresh = useDebouncedCallback(() => router.refresh(), 750);
  useOrganisationEvents(organisationId, (event) => {
    if (entityTypes.includes(event.entity_type)) refresh();
  });
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => router.refresh(), intervalMs);
    return () => clearInterval(timer);
  }, [active, intervalMs, router]);
  return null;
}
