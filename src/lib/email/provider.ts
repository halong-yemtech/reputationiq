import { createHash } from "node:crypto";
import type { ExecutionMode } from "@/lib/safety/live-mode";

/**
 * Email provider adapters (EMAIL_ENGINE.md §5). Only the simulated provider
 * exists: it never opens a network connection. A real provider is added only
 * after the owner selects one, its terms are reviewed and live sending is
 * explicitly approved.
 */
export interface OutboundEmail {
  messageId: string;
  /** Passed to the provider as its idempotency key where supported. */
  idempotencyKey: string;
  messageIdHeader: string;
  from: { name: string; address: string };
  to: { name: string | null; address: string };
  replyTo: string | null;
  subject: string;
  text: string;
  html: string | null;
  headers: Record<string, string>;
}

export interface EmailProvider {
  readonly key: string;
  readonly isSimulated: boolean;
  send(message: OutboundEmail): Promise<{ providerMessageId: string }>;
}

export class EmailProviderUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EmailProviderUnavailableError";
  }
}

/** Deterministic provider ids, so a retried send of the same message gets the same id. */
export class SimulatedEmailProvider implements EmailProvider {
  readonly key = "simulated";
  readonly isSimulated = true;
  async send(message: OutboundEmail): Promise<{ providerMessageId: string }> {
    const digest = createHash("sha256").update(message.idempotencyKey).digest("hex");
    return { providerMessageId: `sim_${digest.slice(0, 32)}` };
  }
}

export type EmailProviderResolver = (providerKey: string, mode: ExecutionMode) => EmailProvider;

/**
 *   'simulated'                -> SimulatedEmailProvider
 *   a real provider, simulation -> SimulatedEmailProvider standing in (synthetic)
 *   a real provider, live       -> no adapter installed: fails closed
 */
export const resolveEmailProvider: EmailProviderResolver = (providerKey, mode) => {
  if (providerKey === "simulated" || mode === "simulation") return new SimulatedEmailProvider();
  throw new EmailProviderUnavailableError(
    `No live adapter is installed for the email provider "${providerKey}". Live sending needs an approved, reviewed adapter.`,
  );
};
