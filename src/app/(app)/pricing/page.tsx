import type { Metadata } from "next";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { ActivatePricingButton, PricingVersionEditor } from "@/components/commercial/pricing-editor";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { formatAud } from "@/lib/commercial/pricing";
import { fetchPricingVersions } from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/server";
import { bpsToPercent } from "@/lib/validation/schemas";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Pricing Rules" };

export default async function PricingPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "pricing.read")) return <AccessDenied permission="pricing.read" />;
  const versions = await fetchPricingVersions(await createClient(), org.organisation_id);
  const canManage = can(org, "pricing.manage");

  return (
    <>
      <PageHeader
        title="Pricing Rules"
        description="Versioned success-fee pricing in integer cents. The AI only chooses among options computed from the active version; it never sees the floor price. Quotes and agreements keep the version they used."
      />
      {canManage && versions.length === 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>First pricing version</CardTitle>
          </CardHeader>
          <CardContent>
            <PricingVersionEditor version={null} canManage />
          </CardContent>
        </Card>
      ) : null}
      {versions.map((v) => (
        <Card key={v.id}>
          <CardHeader>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle>
                v{v.version} · {v.name}
              </CardTitle>
              <div className="flex items-center gap-2">
                <StatusBadge tone={toneForStatus(v.status)}>{humanise(v.status)}</StatusBadge>
                {canManage && v.status === "draft" ? <ActivatePricingButton versionId={v.id} /> : null}
              </div>
            </div>
            <CardDescription>
              {v.activated_at ? (
                <>
                  Activated <DateTime value={v.activated_at} />
                </>
              ) : (
                <>
                  Created <DateTime value={v.created_at} />
                </>
              )}
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <dt className="text-foreground-lighter">Standard price</dt>
                <dd className="tabular-nums">{formatAud(v.standard_unit_price_cents)} per removed review</dd>
              </div>
              <div>
                <dt className="text-foreground-lighter">Floor price</dt>
                <dd className="tabular-nums">{formatAud(v.minimum_unit_price_cents)}</dd>
              </div>
              <div>
                <dt className="text-foreground-lighter">Largest automatic discount</dt>
                <dd>{bpsToPercent(v.max_auto_discount_bps)}%</dd>
              </div>
              <div>
                <dt className="text-foreground-lighter">Minimum order</dt>
                <dd className="tabular-nums">{formatAud(v.minimum_order_cents)}</dd>
              </div>
              <div>
                <dt className="text-foreground-lighter">GST</dt>
                <dd>{v.gst_registered ? `${bpsToPercent(v.gst_rate_bps)}%` : "Not registered"}</dd>
              </div>
              <div>
                <dt className="text-foreground-lighter">Quote validity · payment terms</dt>
                <dd>
                  {v.quote_validity_days} days · {v.payment_terms_days} days
                </dd>
              </div>
              <div>
                <dt className="text-foreground-lighter">Volume discounts</dt>
                <dd>
                  {v.volume_tiers.length === 0
                    ? "None"
                    : v.volume_tiers.map((t) => `${t.min_qty}+: ${bpsToPercent(t.discount_bps)}%`).join(", ")}
                </dd>
              </div>
              <div>
                <dt className="text-foreground-lighter">Industry prices · packages</dt>
                <dd>
                  {Object.keys(v.industry_overrides).length} · {v.packages.length}
                </dd>
              </div>
            </dl>
            {v.notes ? <p className="text-sm text-foreground-light">{v.notes}</p> : null}
            <PricingVersionEditor version={v} canManage={canManage} />
          </CardContent>
        </Card>
      ))}
    </>
  );
}
