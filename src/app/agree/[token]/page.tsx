import type { Metadata } from "next";
import { z } from "zod";
import { AcceptAgreementForm } from "@/components/commercial/agreement-actions";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatAud } from "@/lib/commercial/pricing";
import { agreementContentSchema } from "@/lib/data/queries";
import { createAdminClient } from "@/lib/supabase/admin";
import { bpsToPercent } from "@/lib/validation/schemas";

export const metadata: Metadata = { title: "Agreement", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

const viewSchema = z
  .object({
    status: z.string(),
    expired: z.boolean(),
    number: z.number().int(),
    content: agreementContentSchema,
    terms: z.object({ title: z.string(), body: z.string(), version: z.number().int() }),
    accepted_at: z.string().nullable(),
    is_synthetic: z.boolean(),
  })
  .nullable();

/**
 * Public acceptance page (no sign-in). Opening the link only shows the
 * agreement; acceptance needs a typed name and two explicit confirmations.
 * The token is single use: only its hash is stored and it is cleared on acceptance.
 */
export default async function AgreePage(props: PageProps<"/agree/[token]">) {
  const { token } = await props.params;
  let view: z.infer<typeof viewSchema> = null;
  if (/^[A-Za-z0-9]{32,128}$/.test(token)) {
    const { data } = await createAdminClient().rpc("get_agreement_by_token", { p_token: token });
    view = viewSchema.safeParse(data).data ?? null;
  }

  return (
    <main className="flex min-h-svh justify-center bg-surface-100 p-6">
      <Card className="w-full max-w-2xl">
        <CardHeader>
          <CardTitle>{view ? `Agreement A-${view.number}` : "Agreement"}</CardTitle>
          <CardDescription>
            {view ? `${view.content.customer.business_name}${view.is_synthetic ? " · SYNTHETIC TEST DATA" : ""}` : "This link is not valid, has been used, or has expired."}
          </CardDescription>
        </CardHeader>
        {view ? (
          <CardContent className="space-y-4 text-sm">
            <section className="space-y-1">
              <h2 className="font-medium">Customer</h2>
              <p>
                {view.content.customer.legal_name ?? view.content.customer.business_name}
                {view.content.customer.abn ? `, ABN ${view.content.customer.abn}` : ""}
              </p>
              <p className="text-foreground-light">{view.content.customer.address}</p>
              <p className="text-foreground-light">Representative: {[view.content.representative.name, view.content.representative.email].filter(Boolean).join(", ")}</p>
            </section>
            <section className="space-y-1">
              <h2 className="font-medium">Reviews covered</h2>
              <p>{view.content.reviews.length} review(s) we assessed as potential breaches of Google&apos;s policies.</p>
              <p>{view.content.scope}</p>
            </section>
            <section className="space-y-1">
              <h2 className="font-medium">Price</h2>
              <p>
                {formatAud(view.content.unit_price_cents)} per removed review, plus GST ({bpsToPercent(view.content.gst_rate_bps)}%). If all{" "}
                {view.content.quantity} are removed: {formatAud(view.content.estimated_subtotal_cents)} + {formatAud(view.content.estimated_gst_cents)} GST ={" "}
                {formatAud(view.content.estimated_total_cents)}.
              </p>
              <p>{view.content.billing_conditions}</p>
              <p>{view.content.success_criteria}</p>
              <p>{view.content.payment_deadline}</p>
            </section>
            <section className="space-y-1">
              <h2 className="font-medium">
                {view.terms.title} (version {view.terms.version})
              </h2>
              <div className="max-h-80 overflow-y-auto whitespace-pre-line rounded-md border p-3 text-xs">{view.terms.body}</div>
            </section>
            {view.status === "sent" && !view.expired ? (
              <AcceptAgreementForm token={token} />
            ) : (
              <p role="status" className="text-foreground-light">
                {view.accepted_at ? "This agreement has already been accepted." : "This agreement can no longer be accepted. Please contact us for a new link."}
              </p>
            )}
          </CardContent>
        ) : null}
      </Card>
    </main>
  );
}
