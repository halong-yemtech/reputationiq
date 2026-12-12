import {
  ArrowDownToLineIcon,
  BadgeDollarSignIcon,
  CalendarClockIcon,
  FactoryIcon,
  FilePlusIcon,
  LayersIcon,
  PercentIcon,
  ReceiptIcon,
  ShoppingCartIcon,
  TagsIcon,
} from "lucide-react";
import type { Metadata } from "next";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { DetailGrid, DetailItem, SectionCard } from "@/components/common/detail";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { ActivatePricingButton, PricingVersionEditor } from "@/components/commercial/pricing-editor";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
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
  const active = versions.find((v) => v.status === "active");
  const drafts = versions.filter((v) => v.status === "draft").length;

  return (
    <>
      <PageHeader
        title="Pricing Rules"
        description="Versioned success-fee pricing in integer cents. The AI only chooses among options computed from the active version; it never sees the floor price. Quotes and agreements keep the version they used."
        meta={
          versions.length > 0 ? (
            <>
              {active ? (
                <StatusBadge tone="ok">
                  Active: v{active.version} · {formatAud(active.standard_unit_price_cents)} per removed review
                </StatusBadge>
              ) : (
                <StatusBadge tone="warning">No active version</StatusBadge>
              )}
              <Badge variant="outline">
                {versions.length} version{versions.length === 1 ? "" : "s"}
                {drafts > 0 ? ` · ${drafts} draft${drafts === 1 ? "" : "s"}` : ""}
              </Badge>
            </>
          ) : null
        }
      />
      {versions.length === 0 ? (
        canManage ? (
          <SectionCard
            title="First pricing version"
            icon={FilePlusIcon}
            description="Set the standard and floor prices, discounts and GST. It starts as a draft; nothing is quoted until it is activated."
          >
            <PricingVersionEditor version={null} canManage />
          </SectionCard>
        ) : (
          <Card>
            <EmptyState icon={TagsIcon} title="No pricing versions yet" description="An administrator sets up and activates the first pricing version." />
          </Card>
        )
      ) : null}
      {versions.map((v) => (
        <SectionCard
          key={v.id}
          title={`v${v.version} · ${v.name}`}
          icon={TagsIcon}
          className={v.status === "active" ? "border-brand/40" : undefined}
          description={
            v.activated_at ? (
              <>
                Activated <DateTime value={v.activated_at} />
              </>
            ) : (
              <>
                Created <DateTime value={v.created_at} />
              </>
            )
          }
          actions={
            <>
              <StatusBadge tone={toneForStatus(v.status)}>{humanise(v.status)}</StatusBadge>
              {canManage && v.status === "draft" ? <ActivatePricingButton versionId={v.id} /> : null}
            </>
          }
        >
          <div className="space-y-5">
            <DetailGrid columns={4}>
              <DetailItem label="Standard price" icon={BadgeDollarSignIcon}>
                <span className="font-medium tabular-nums">{formatAud(v.standard_unit_price_cents)}</span>
                <span className="text-foreground-lighter"> per removed review</span>
              </DetailItem>
              <DetailItem label="Floor price" icon={ArrowDownToLineIcon}>
                <span className="tabular-nums">{formatAud(v.minimum_unit_price_cents)}</span>
              </DetailItem>
              <DetailItem label="Largest automatic discount" icon={PercentIcon}>
                {bpsToPercent(v.max_auto_discount_bps)}%
              </DetailItem>
              <DetailItem label="Minimum order" icon={ShoppingCartIcon}>
                <span className="tabular-nums">{formatAud(v.minimum_order_cents)}</span>
              </DetailItem>
              <DetailItem label="GST" icon={ReceiptIcon}>
                {v.gst_registered ? `${bpsToPercent(v.gst_rate_bps)}%` : "Not registered"}
              </DetailItem>
              <DetailItem label="Quote validity · payment terms" icon={CalendarClockIcon}>
                {v.quote_validity_days} days · {v.payment_terms_days} days
              </DetailItem>
              <DetailItem label="Volume discounts" icon={LayersIcon}>
                {v.volume_tiers.length === 0 ? (
                  "None"
                ) : (
                  <span className="flex flex-wrap gap-1">
                    {v.volume_tiers.map((t) => (
                      <span key={`${t.min_qty}-${t.discount_bps}`} className="rounded-md border bg-surface-100 px-1.5 py-0.5 text-xs text-foreground-light tabular-nums">
                        {t.min_qty}+: {bpsToPercent(t.discount_bps)}%
                      </span>
                    ))}
                  </span>
                )}
              </DetailItem>
              <DetailItem label="Industry prices · packages" icon={FactoryIcon}>
                {Object.keys(v.industry_overrides).length} · {v.packages.length}
              </DetailItem>
            </DetailGrid>
            {v.notes ? <p className="rounded-lg border bg-surface-100 px-3 py-2 text-sm text-foreground-light">{v.notes}</p> : null}
            <PricingVersionEditor version={v} canManage={canManage} />
          </div>
        </SectionCard>
      ))}
    </>
  );
}
