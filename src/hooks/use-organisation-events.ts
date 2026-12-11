"use client";

import { useEffect, useRef, useState } from "react";
import { eventBroadcastSchema, orgEventTopic, type EventBroadcast } from "@/lib/events/envelope";
import { createClient } from "@/lib/supabase/client";

export type RealtimeStatus = "connecting" | "live" | "offline";

/**
 * Subscribes to the organisation's private realtime topic. Broadcasts carry
 * no metadata; consumers refetch through RLS-protected queries. Polling
 * remains the fallback, so a dropped connection only slows updates.
 */
export function useOrganisationEvents(organisationId: string, onEvent: (event: EventBroadcast) => void): RealtimeStatus {
  const [status, setStatus] = useState<RealtimeStatus>("connecting");
  const handler = useRef(onEvent);
  useEffect(() => {
    handler.current = onEvent;
  }, [onEvent]);

  useEffect(() => {
    const supabase = createClient();
    let cancelled = false;
    const channel = supabase.channel(orgEventTopic(organisationId), { config: { private: true } });

    void (async () => {
      await supabase.realtime.setAuth();
      if (cancelled) return;
      channel
        .on("broadcast", { event: "domain_event" }, (message) => {
          const parsed = eventBroadcastSchema.safeParse(message.payload);
          if (parsed.success) handler.current(parsed.data);
        })
        .subscribe((state) => {
          if (cancelled) return;
          if (state === "SUBSCRIBED") setStatus("live");
          else if (state === "CHANNEL_ERROR" || state === "TIMED_OUT" || state === "CLOSED") setStatus("offline");
        });
    })();

    return () => {
      cancelled = true;
      void supabase.removeChannel(channel);
    };
  }, [organisationId]);

  return status;
}
