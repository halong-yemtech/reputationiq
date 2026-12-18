import { StatusBadge } from "@/components/common/status-badge";

/**
 * Whether the customer authorised us to report their reviews to Google: with the order they
 * confirm they may act for the business and accept the terms. Shown on the order in the customer
 * file (it replaced the separate Google authorisations list); the printable authorisation is
 * under Documents. The time and address are part of the evidence and read out for screen readers.
 */
export function AuthorisationBadge({
  order,
}: {
  order: { authority_confirmed: boolean; terms_accepted_at: string | null; created_at: string; client_ip: string | null };
}) {
  const when = order.terms_accepted_at ?? order.created_at;
  const at = new Date(when).toLocaleString("en-AU", { day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit" });
  const evidence = `Given ${at}${order.client_ip ? ` from ${order.client_ip}` : ""}`;
  if (order.authority_confirmed && order.terms_accepted_at) {
    return (
      <span title={evidence}>
        <StatusBadge tone="ok">Authorised · terms accepted</StatusBadge>
        <span className="sr-only">. {evidence}.</span>
      </span>
    );
  }
  if (order.authority_confirmed) {
    return (
      <span title="The customer confirmed they may act for the business, but no acceptance of the terms is recorded (the order came before the terms tick).">
        <StatusBadge tone="warning">Terms not recorded</StatusBadge>
      </span>
    );
  }
  return (
    <span title="The customer did not confirm they may act for the business. Do not report these reviews until they do.">
      <StatusBadge tone="critical">Not authorised</StatusBadge>
    </span>
  );
}
