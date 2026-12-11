import { z } from "zod";

export const ACTOR_TYPES = ["user", "automation", "system", "webhook", "ai"] as const;
export type ActorType = (typeof ACTOR_TYPES)[number];

/** Full event envelope, as stored in public.domain_events and handed to jobs. */
export const domainEventEnvelopeSchema = z.object({
  id: z.uuid(),
  event_type: z.string(),
  event_version: z.number().int().min(1),
  entity_type: z.string(),
  entity_id: z.uuid(),
  correlation_id: z.uuid(),
  causation_id: z.uuid().nullable(),
  occurred_at: z.string(),
  actor_type: z.enum(ACTOR_TYPES),
  actor_id: z.string().nullable(),
  source: z.string(),
  metadata: z.record(z.string(), z.unknown()),
  idempotency_key: z.string(),
  is_synthetic: z.boolean(),
});
export type DomainEventEnvelope = z.infer<typeof domainEventEnvelopeSchema>;

/**
 * Compact summary broadcast over Supabase Realtime (no metadata: clients
 * fetch details through RLS-protected queries).
 */
export const eventBroadcastSchema = z.object({
  id: z.uuid(),
  seq: z.number().int(),
  event_type: z.string(),
  entity_type: z.string(),
  entity_id: z.uuid(),
  actor_type: z.enum(ACTOR_TYPES),
  source: z.string(),
  recorded_at: z.string(),
  correlation_id: z.uuid(),
  is_synthetic: z.boolean(),
});
export type EventBroadcast = z.infer<typeof eventBroadcastSchema>;

/** Row shape read from public.domain_events for the activity feed. */
export const activityEventSchema = eventBroadcastSchema.extend({
  actor_id: z.string().nullable(),
  metadata: z.record(z.string(), z.unknown()),
});
export type ActivityEvent = z.infer<typeof activityEventSchema>;

export function orgEventTopic(organisationId: string): string {
  return `org:${organisationId}:events`;
}
