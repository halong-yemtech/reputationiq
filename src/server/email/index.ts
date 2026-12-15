import "server-only";
import {
  buildMailerSendRequest,
  classifyNetworkError,
  interpretMailerSendResponse,
  MAILERSEND_API_URL,
  type MailerSendFailure,
} from "@/lib/email/mailersend";
import { EmailProviderUnavailableError, registerLiveEmailProvider, type EmailProvider } from "@/lib/email/provider";

/**
 * Installs the MailerSend adapter. Importing this module sends nothing: the
 * adapter is used only for an approved MailerSend identity while the
 * organisation is in live mode and the deployment sets
 * LIVE_SIDE_EFFECTS_ENABLED (email.send resolves the provider per message),
 * and the outbound_email kill switch is resumed. Imported by the worker route.
 */

const TIMEOUT_MS = 15_000;

function raise(outcome: MailerSendFailure): never {
  // email.send blocks the message on EmailProviderUnavailableError and
  // retries (with backoff) on anything else.
  if (outcome.kind === "rejected") throw new EmailProviderUnavailableError(outcome.detail);
  throw new Error(outcome.detail);
}

registerLiveEmailProvider("mailersend", (): EmailProvider => {
  const token = process.env.MAILERSEND_API_TOKEN?.trim();
  if (!token) throw new EmailProviderUnavailableError("MAILERSEND_API_TOKEN is not set, so MailerSend cannot send.");
  return {
    key: "mailersend",
    isSimulated: false,
    async send(message) {
      let response: Response;
      try {
        response = await fetch(MAILERSEND_API_URL, {
          method: "POST",
          headers: {
            authorization: `Bearer ${token}`,
            "content-type": "application/json",
            accept: "application/json",
            "x-requested-with": "XMLHttpRequest",
          },
          body: JSON.stringify(buildMailerSendRequest(message)),
          redirect: "error",
          cache: "no-store",
          signal: AbortSignal.timeout(TIMEOUT_MS),
        });
      } catch (error) {
        return raise(classifyNetworkError(error));
      }
      const body = response.status === 202 ? "" : (await response.text().catch(() => "")).slice(0, 20_000);
      const outcome = interpretMailerSendResponse(response.status, response.headers, body);
      if (outcome.kind !== "sent") return raise(outcome);
      return { providerMessageId: outcome.providerMessageId };
    },
  };
});

export {};
