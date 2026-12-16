import { createHash } from "node:crypto";
import { z } from "zod";

/**
 * Simulated delivery outcomes and replies (EMAIL_ENGINE.md §7). Deterministic
 * per message, so a retried simulation produces the same events, which the
 * webhook path deduplicates. Every reply text is labelled synthetic.
 */
export const simulationSettingsSchema = z
  .object({
    hard_bounce_rate: z.number().min(0).max(1).default(0.03),
    soft_bounce_rate: z.number().min(0).max(1).default(0.02),
    complaint_rate: z.number().min(0).max(1).default(0.01),
    reply_rate: z.number().min(0).max(1).default(0.25),
    /** Set by a simulation scenario so its outcomes replay exactly (see `outcomeKey`). */
    seed: z.number().int().min(0).max(2_147_483_647).optional(),
  })
  .loose();
export type SimulationSettings = z.infer<typeof simulationSettingsSchema>;

export const SYNTHETIC_REPLY_PREFIX = "[Synthetic reply]";

const REPLIES: readonly { text: string; autoSubmitted: boolean; subjectPrefix?: string }[] = [
  { text: "Thanks for reaching out. How much would this cost us?", autoSubmitted: false },
  { text: "Can you tell me more about how this works?", autoSubmitted: false },
  { text: "Please unsubscribe me from these emails.", autoSubmitted: false },
  { text: "Not interested, thanks.", autoSubmitted: false },
  { text: "I am out of the office until Monday with limited access to email.", autoSubmitted: true, subjectPrefix: "Automatic reply: " },
  { text: "This is spam. Stop emailing us or I will report you.", autoSubmitted: false },
  { text: "Please note we have new bank account details, please update your records.", autoSubmitted: false },
];

/** A number in [0, 1) from a message id and a salt. */
export function unitHash(key: string, salt: string): number {
  const hex = createHash("sha256").update(`${key}:${salt}`).digest("hex").slice(0, 12);
  return Number.parseInt(hex, 16) / 2 ** 48;
}

/**
 * What a message's simulated outcome is drawn from. Message ids are random, so without a
 * seed every send is a fresh draw. With a seed, the draw depends only on the seed and the
 * recipient, so the same scenario produces the same bounces and replies on every run
 * (specification §39); a recipient then answers each email of a sequence the same way.
 */
export function outcomeKey(messageId: string, toAddress: string, settings: SimulationSettings): string {
  return settings.seed === undefined ? messageId : `seed:${settings.seed}:${toAddress.trim().toLowerCase()}`;
}

export interface SimulatedOutcome {
  delivery: { status: "delivered" } | { status: "bounced"; bounce_type: "hard" | "soft" };
  complaint: boolean;
  reply: { text: string; autoSubmitted: boolean; subjectPrefix: string } | null;
}

export function simulateOutcome(key: string, kind: string, settings: SimulationSettings): SimulatedOutcome {
  const d = unitHash(key, "delivery");
  if (kind !== "campaign") return { delivery: { status: "delivered" }, complaint: false, reply: null };
  if (d < settings.hard_bounce_rate) return { delivery: { status: "bounced", bounce_type: "hard" }, complaint: false, reply: null };
  if (d < settings.hard_bounce_rate + settings.soft_bounce_rate) {
    return { delivery: { status: "bounced", bounce_type: "soft" }, complaint: false, reply: null };
  }
  const complaint = unitHash(key, "complaint") < settings.complaint_rate;
  if (complaint) return { delivery: { status: "delivered" }, complaint, reply: null };
  if (unitHash(key, "reply") >= settings.reply_rate) return { delivery: { status: "delivered" }, complaint: false, reply: null };
  const pick = REPLIES[Math.floor(unitHash(key, "reply-kind") * REPLIES.length)]!;
  return {
    delivery: { status: "delivered" },
    complaint: false,
    reply: { text: `${SYNTHETIC_REPLY_PREFIX} ${pick.text}`, autoSubmitted: pick.autoSubmitted, subjectPrefix: pick.subjectPrefix ?? "Re: " },
  };
}
