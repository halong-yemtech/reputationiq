import { FlagIcon, StarIcon, UsersIcon, type LucideIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { DateTime } from "@/components/common/date-time";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { StarRating } from "@/components/common/star-rating";
import { StatCard, StatCardGrid, type StatTone } from "@/components/common/stat-card";
import { StatusBadge, type Tone } from "@/components/common/status-badge";
import { fetchCustomerBusinessIds, fetchNewNegativeReviews, NEW_REVIEW_DAYS } from "@/lib/data/sales";
import { classificationLabel } from "@/lib/intelligence/classification";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "New reviews" };

/** Request time helpers: a server component renders once per request. */
const isoDaysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();

const n = (v: number) => v.toLocaleString("en-AU");

const ELIGIBILITY_LABELS: Record<string, string> = {
  potentially_eligible: "May breach a policy",
  needs_review: "Needs a look",
  not_eligible: "Genuine opinion",
};
const ELIGIBILITY_TONES: Record<string, Tone> = { potentially_eligible: "warning", needs_review: "info", not_eligible: "neutral" };

/**
 * New 1–3 star reviews from the last 30 days, customers first: a reason to
 * call a customer back (more reviews to add to an order) or a fresh lead.
 * Only reviews still kept under the provider's terms are shown.
 */
export default async function NewReviewsPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "reviews.read")) return <AccessDenied permission="reviews.read" />;

  const client = await createClient();
  const since = isoDaysAgo(NEW_REVIEW_DAYS);
  const [reviews, customers] = await Promise.all([
    fetchNewNegativeReviews(client, org.organisation_id, since),
    can(org, "orders.read") ? fetchCustomerBusinessIds(client, org.organisation_id) : Promise.resolve(new Set<string>()),
  ]);
  const sorted = [...reviews].sort(
    (a, b) => Number(customers.has(b.business_id)) - Number(customers.has(a.business_id)) || b.published_at.localeCompare(a.published_at),
  );

  const onCustomers = reviews.filter((r) => customers.has(r.business_id));
  const businesses = new Set(reviews.map((r) => r.business_id));
  const mayBreach = reviews.filter((r) => r.eligibility === "potentially_eligible").length;
  const stats: { label: string; value: string; icon: LucideIcon; tone: StatTone; hint: string }[] = [
    { label: "New negative reviews", value: n(reviews.length), icon: StarIcon, tone: "rating", hint: `1–3 stars, last ${NEW_REVIEW_DAYS} days` },
    {
      label: "On customers",
      value: n(onCustomers.length),
      icon: UsersIcon,
      tone: "brand",
      hint: `${n(new Set(onCustomers.map((r) => r.business_id)).size)} customers to tell`,
    },
    { label: "Businesses", value: n(businesses.size), icon: UsersIcon, tone: "default", hint: "With at least one new review" },
    { label: "May breach a policy", value: n(mayBreach), icon: FlagIcon, tone: mayBreach > 0 ? "warning" : "default", hint: "By the automatic assessment; a person checks" },
  ];

  const rows: DataRow[] = sorted.map((r) => {
    const customer = customers.has(r.business_id);
    return {
      id: r.id,
      search: `${r.business_name} ${r.business_location} ${r.author_label ?? ""} ${classificationLabel(r.classification)}`,
      facets: {
        kind: customer ? "customer" : "lead",
        rating: String(r.rating),
        eligibility: r.eligibility ?? "unassessed",
      },
      sort: {
        business: r.business_name,
        rating: r.rating,
        published: r.published_at,
        seen: r.first_seen_at,
      },
      export: {
        business: r.business_name,
        kind: customer ? "Customer" : "Lead",
        assessment: r.classification ? classificationLabel(r.classification) : "Not assessed",
      },
      cells: {
        business: (
          <div className="min-w-0">
            <Link href={`/businesses/${r.business_id}`} className="font-medium text-brand-link hover:underline">
              {r.business_name}
            </Link>
            <div className="text-xs text-foreground-lighter">{r.business_location || null}</div>
          </div>
        ),
        kind: (
          <div className="flex flex-wrap gap-1">
            <StatusBadge tone={customer ? "ok" : "neutral"}>{customer ? "Customer" : "Lead"}</StatusBadge>
            {r.is_synthetic ? <StatusBadge tone="info">Synthetic</StatusBadge> : null}
          </div>
        ),
        rating: <StarRating value={r.rating} size="xs" />,
        published: <DateTime value={r.published_at} relative={false} />,
        seen: <DateTime value={r.first_seen_at} />,
        author: <span className="text-sm">{r.author_label ?? "Anonymous"}</span>,
        assessment: r.classification ? (
          <div className="min-w-0 text-xs">
            <div className="text-foreground">
              {classificationLabel(r.classification)}
              {r.verified ? <span className="text-foreground-lighter"> · checked</span> : null}
            </div>
            {r.eligibility ? (
              <StatusBadge tone={ELIGIBILITY_TONES[r.eligibility] ?? "neutral"}>{ELIGIBILITY_LABELS[r.eligibility] ?? r.eligibility}</StatusBadge>
            ) : null}
          </div>
        ) : (
          <span className="text-xs text-foreground-lighter">Not assessed</span>
        ),
        online: r.still_online ? (
          <span className="text-xs">Online</span>
        ) : (
          <span className="text-xs text-foreground-lighter">Not returned last time</span>
        ),
      },
    };
  });

  return (
    <>
      <PageHeader
        title="New reviews"
        description={`1–3 star reviews published in the last ${NEW_REVIEW_DAYS} days, customers first. A new review on a customer is a reason to call: it can be added to an order. The assessment is a hint; a person decides before anything is reported.`}
      >
        <StatCardGrid>
          {stats.map((s) => (
            <StatCard key={s.label} label={s.label} value={s.value} icon={s.icon} tone={s.tone} hint={s.hint} />
          ))}
        </StatCardGrid>
      </PageHeader>
      <DataTable
        noun="reviews"
        searchPlaceholder="Business, place, author or assessment"
        columns={[
          { key: "business", header: "Business", sortable: true },
          { key: "kind", header: "Customer or lead" },
          { key: "rating", header: "Rating", sortable: true, format: "count", measure: false },
          { key: "published", header: "Published", sortable: true, format: "date" },
          { key: "seen", header: "First seen", sortable: true, format: "date", hidden: true },
          { key: "author", header: "Author", hideBelow: "lg" },
          { key: "assessment", header: "Assessment" },
          { key: "online", header: "On Google", hidden: true },
        ]}
        facets={[
          {
            key: "kind",
            label: "Customer or lead",
            allLabel: "Customers and leads",
            options: [
              { value: "customer", label: "Customers" },
              { value: "lead", label: "Leads" },
            ],
          },
          {
            key: "rating",
            label: "Rating",
            allLabel: "Any rating",
            options: ["1", "2", "3"].map((v) => ({ value: v, label: `${v} star${v === "1" ? "" : "s"}` })),
          },
          {
            key: "eligibility",
            label: "Assessment",
            allLabel: "Any assessment",
            options: [
              ...Object.entries(ELIGIBILITY_LABELS).map(([value, label]) => ({ value, label })),
              { value: "unassessed", label: "Not assessed" },
            ],
          },
        ]}
        rows={rows}
        empty={
          <EmptyState
            icon={StarIcon}
            title="No new negative reviews"
            description={`No 1–3 star review was published in the last ${NEW_REVIEW_DAYS} days on a business whose reviews the CRM keeps.`}
          />
        }
      />
    </>
  );
}
