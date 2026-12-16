import { createHash } from "node:crypto";
import type { ExecutionMode } from "@/lib/safety/live-mode";

/**
 * Email provider adapters (EMAIL_ENGINE.md §5). The simulated provider never
 * opens a network connection. Live adapters (MailerSend) are registered by
 * server-only modules (src/server/email) and are used only when the
 * organisation and the deployment are both live; in simulation every message
 * goes to the simulated provider, whatever its identity's provider.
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
  /** Open and click tracking, from the sending identity's settings; off when absent. */
  tracking?: { opens: boolean; clicks: boolean };
  /** Outreach phase 1: a test message addressed to the organisation's own test inbox. */
  isTest?: boolean;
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

/** Builds a live adapter; throws EmailProviderUnavailableError when it is not configured. */
export type LiveEmailProviderFactory = () => EmailProvider;
const liveProviders = new Map<string, LiveEmailProviderFactory>();

/** Called once by a server-only module; the worker route imports it. */
export function registerLiveEmailProvider(key: string, factory: LiveEmailProviderFactory): void {
  liveProviders.set(key, factory);
}

/**
 *   'simulated'                 -> SimulatedEmailProvider
 *   a real provider, simulation -> SimulatedEmailProvider standing in (synthetic)
 *   a real provider, live       -> its registered adapter, or fails closed
 */
export const resolveEmailProvider: EmailProviderResolver = (providerKey, mode) => {
  if (providerKey === "simulated" || mode === "simulation") return new SimulatedEmailProvider();
  const factory = liveProviders.get(providerKey);
  if (!factory) {
    throw new EmailProviderUnavailableError(
      `No live adapter is installed for the email provider "${providerKey}". Live sending needs an approved, reviewed adapter.`,
    );
  }
  return factory();
};
