import {
  Building2Icon,
  CalendarPlusIcon,
  CameraIcon,
  DatabaseIcon,
  EyeIcon,
  FactoryIcon,
  FingerprintIcon,
  GitMergeIcon,
  GlobeIcon,
  LandmarkIcon,
  MailIcon,
  MapPinIcon,
  MapPinnedIcon,
  NetworkIcon,
  PhoneIcon,
  RefreshCwIcon,
  ShoppingCartIcon,
  TagsIcon,
} from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccessDenied } from "@/components/common/access-denied";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { DateTime } from "@/components/common/date-time";
import { BackLink, DetailGrid, DetailItem, DetailLayout, SectionCard, Timeline } from "@/components/common/detail";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader, SectionHeading } from "@/components/common/page-header";
import { StarRating } from "@/components/common/star-rating";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { BusinessRecordActions } from "@/components/businesses/business-record-actions";
import { CandidateActions } from "@/components/businesses/candidate-actions";
import { MatchSignals } from "@/components/businesses/match-signals";
import { CustomerContactCard, DocumentsCard, HistoryCard, MarketingCard } from "@/components/orders/customer-panels";
import {
  GoogleReportsCard,
  OrderedReviewsCard,
  OrderInvoicesCard,
  OrderSummaryCard,
  type OrderPermissions,
} from "@/components/orders/order-file";
import { OrderStatusBadge } from "@/components/orders/order-status";
import { CopyButton, LogCallDialog } from "@/components/orders/order-workflow";
import { ContactsPanel } from "@/components/outreach/contacts-panel";
import { PlaceLinkSection } from "@/components/places/place-link-section";
import { RatingPopover } from "@/components/reviews/rating-popover";
import { ReviewIntelligenceCard } from "@/components/reviews/review-intelligence-card";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { fetchGoogleReportEmails } from "@/lib/data/google-emails";
import {
  fetchBusinessEmails,
  fetchBusinessNotes,
  fetchLeadCalls,
  fetchOrderFile,
  fetchOrders,
  fetchVisits,
  type OrderFile,
} from "@/lib/data/orders";
import {
  fetchBusinessContacts,
  fetchEmailLookup,
  fetchOrderPageSettings,
  fetchOutreachPolicy,
  fetchBusinessDetail,
  fetchBusinessReviewIntelligence,
  fetchProfileNames,
  fetchOpportunityIdForBusiness,
  fetchPlaceLink,
  QueryError,
  type BusinessDetail,
} from "@/lib/data/queries";
import { industryName } from "@/lib/discovery/reference";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/validation/schemas";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Customer file" };

type Client = Awaited<ReturnType<typeof createClient>>;

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

async function load(client: Client, id: string): Promise<BusinessDetail | null> {
  try {
    return await fetchBusinessDetail(client, id);
  } catch (error) {
    // Not found, or another organisation's record: both are simply "not found" here.
    if (error instanceof QueryError && (error.code === "P0002" || error.code === "42501")) return null;
    throw error;
  }
}

/**
 * Starts a read alongside the record's. If the record turns out not to exist
 * the result is never awaited, so its failure is marked handled here; when it
 * is awaited, a failure still surfaces as before.
 */
function alongside<T>(promise: Promise<T>): Promise<T> {
  promise.catch(() => undefined);
  return promise;
}

export default async function BusinessPage(props: PageProps<"/businesses/[businessId]">) {
  const { businessId } = await props.params;
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "businesses.read")) return <AccessDenied permission="businesses.read" />;
  if (!isUuid(businessId)) notFound();

  // The record and the panels around it are read in parallel; the database
  // checks access on every one of them.
  const client = await createClient();
  const detailPromise = load(client, businessId);
  const reviewsPromise = can(org, "reviews.read") ? alongside(fetchBusinessReviewIntelligence(client, businessId)) : null;
  const opportunityPromise = can(org, "opportunities.read") ? alongside(fetchOpportunityIdForBusiness(client, businessId)) : null;
  const contactsPromise = can(org, "contacts.read") ? alongside(fetchBusinessContacts(client, businessId)) : null;
  const lookupPromise = can(org, "contacts.read") ? alongside(fetchEmailLookup(client, businessId)) : null;
  const policyPromise = can(org, "contacts.read") ? alongside(fetchOutreachPolicy(client, org.organisation_id)) : null;
  const placeLinkPromise = alongside(fetchPlaceLink(client, businessId));
  const canOrders = can(org, "orders.read");
  const ordersPromise = canOrders ? alongside(fetchOrders(client, org.organisation_id, { businessId, limit: 50 })) : null;
  const settingsPromise = canOrders ? alongside(fetchOrderPageSettings(client, org.organisation_id)) : null;
  const visitsPromise = canOrders ? alongside(fetchVisits(client, org.organisation_id, { businessId, limit: 50 })) : null;
  const emailsPromise = can(org, "campaigns.read") ? alongside(fetchBusinessEmails(client, businessId)) : null;
  const callsPromise = alongside(fetchLeadCalls(client, org.organisation_id, { businessId, limit: 200 }));
  const notesPromise = alongside(fetchBusinessNotes(client, businessId));
  // The selected order (?order=<id>, else the newest) and its reviews, reports and invoices.
  const wanted = first((await props.searchParams).order);
  const filePromise: Promise<OrderFile | null> | null = ordersPromise
    ? alongside(
        ordersPromise.then((orders) => {
          const selected = orders.find((o) => o.id === wanted) ?? orders[0];
          return selected
            ? fetchOrderFile(client, selected.id, { reviews: can(org, "reviews.read"), invoices: can(org, "invoices.read") })
            : null;
        }),
      )
    : null;
  // Google's emails about the selected order (null before that migration).
  const googleEmailsPromise = filePromise
    ? alongside(filePromise.then((f) => (f ? fetchGoogleReportEmails(client, org.organisation_id, { orderId: f.order.id }).catch(() => null) : null)))
    : null;
  const namesPromise = alongside(
    Promise.all([contactsPromise, callsPromise, notesPromise, filePromise]).then(([contacts, calls, notes, file]) =>
      fetchProfileNames(client, [
        ...(contacts ?? []).flatMap((c) => c.consents.flatMap((m) => [m.recorded_by, m.verified_by].filter((x): x is string => Boolean(x)))),
        ...calls.flatMap((c) => (c.called_by ? [c.called_by] : [])),
        ...notes.flatMap((n) => (n.created_by ? [n.created_by] : [])),
        ...(file?.reports ?? []).flatMap((r) => (r.reported_by ? [r.reported_by] : [])),
      ]),
    ),
  );

  const detail = await detailPromise;
  if (!detail) notFound();
  const [reviews, opportunityId, contacts, names, placeLink, emailLookup, outreachPolicy, orders, settings, visits, emails, calls, notes, file, googleEmails] =
    await Promise.all([
      reviewsPromise,
      opportunityPromise,
      contactsPromise,
      namesPromise,
      placeLinkPromise,
      lookupPromise,
      policyPromise,
      ordersPromise,
      settingsPromise,
      visitsPromise,
      emailsPromise,
      callsPromise,
      notesPromise,
      filePromise,
      googleEmailsPromise,
    ]);
  const contactNames = Object.fromEntries(names);
  const base = settings?.base_url ?? null;
  // The kept record's id: a merged record's old id would not open the order page.
  const orderLink = base ? `${base}/order/${detail.business.id}` : null;
  const order = file?.order ?? null;
  const orderPermissions: OrderPermissions = {
    manageOrders: can(org, "orders.manage"),
    report: can(org, "cases.manage"),
    verify: can(org, "cases.verify"),
    invoices: can(org, "invoices.read"),
    manageInvoices: can(org, "invoices.manage"),
  };
  const canCall = can(org, "opportunities.manage") || can(org, "invoices.manage");
  const canNote = canCall || can(org, "orders.manage");
  // Only the customer's own order email: a public listing address is not consent to contact.
  const writeTo = order?.contact_email ?? null;

  const b = detail.business;
  const canManage = can(org, "businesses.manage");
  const providerKeys = [...new Set(detail.identifiers.filter((i) => i.kind === "provider_id").map((i) => i.namespace))].sort();
  const rated = detail.snapshots
    .filter((s) => s.rating !== null)
    .reduce<BusinessDetail["snapshots"][number] | null>((best, s) => (!best || s.fetched_at > best.fetched_at ? s : best), null);
  const pendingCandidates = detail.candidates.filter((c) => c.status === "pending").length;
  const location = [b.suburb, b.state, b.postcode].filter(Boolean).join(" ");

  const candidateStatuses = [...new Set(detail.candidates.map((c) => c.status))].sort();
  const candidateRows: DataRow[] = detail.candidates.map((c) => ({
    id: c.id,
    search: [c.other.display_name, c.other.street, c.other.suburb, c.other.state, c.other.postcode, c.other.phone_e164, c.other.website_domain, c.other.abn]
      .filter(Boolean)
      .join(" "),
    facets: { status: c.status },
    sort: { other: c.other.display_name, why: c.score, status: c.status, suggested: c.created_at },
    export: { status: humanise(c.status) },
    cells: {
      other: (
        <div className="max-w-72 whitespace-normal">
          <div className="flex items-center gap-2">
            <Link href={`/businesses/${c.other.id}`} className="font-medium text-foreground hover:text-brand-link hover:underline">
              {c.other.display_name}
            </Link>
          </div>
          <div className="mt-0.5 flex items-center gap-1 text-xs text-foreground-lighter">
            <MapPinIcon className="size-3 shrink-0" aria-hidden />
            {[c.other.suburb, c.other.state, c.other.postcode].filter(Boolean).join(" ") || "No address"}
          </div>
        </div>
      ),
      why: <MatchSignals score={c.score} signals={c.signals} />,
      status: <StatusBadge tone={toneForStatus(c.status)}>{humanise(c.status)}</StatusBadge>,
      suggested: <DateTime value={c.created_at} />,
      decide:
        c.status === "pending" ? (
          <CandidateActions
            candidateId={c.id}
            keepName={c.keeps_other ? c.other.display_name : b.display_name}
            mergeName={c.keeps_other ? b.display_name : c.other.display_name}
          />
        ) : null,
    },
  }));

  const snapshotProviders = [...new Set(detail.snapshots.map((s) => s.provider_key))].sort();
  const snapshotCapabilities = [...new Set(detail.snapshots.map((s) => s.capability))].sort();
  const snapshotCompleteness = [...new Set(detail.snapshots.map((s) => s.completeness))].sort();
  const snapshotRows: DataRow[] = detail.snapshots.map((s) => ({
    id: `${s.provider_key}:${s.capability}:${s.fetched_at}`,
    search: `${s.provider_key} ${humanise(s.capability)} ${humanise(s.completeness)} ${s.permitted_uses.map(humanise).join(" ")}`,
    facets: { provider: s.provider_key, capability: s.capability, completeness: s.completeness },
    sort: {
      provider: s.provider_key,
      rating: s.rating,
      reviews: s.review_count,
      completeness: s.completeness,
      uses: s.permitted_uses.length,
      fetched: s.fetched_at,
      kept: s.retain_until,
    },
    export: {
      provider: `${s.provider_key} (${humanise(s.capability)})`,
      completeness: humanise(s.completeness),
      uses: s.permitted_uses.map(humanise).join("; ") || "None",
    },
    cells: {
      provider: (
        <div>
          <div className="flex items-center gap-2">
            <span className="font-mono text-xs">{s.provider_key}</span>
          </div>
          <div className="text-xs text-foreground-lighter">{humanise(s.capability)}</div>
        </div>
      ),
      rating: s.rating === null ? <span className="text-foreground-lighter">—</span> : <StarRating value={s.rating} count={s.review_count ?? 0} />,
      reviews: <span className="tabular-nums">{s.review_count === null ? "—" : s.review_count.toLocaleString("en-AU")}</span>,
      completeness: humanise(s.completeness),
      uses: s.permitted_uses.length ? (
        <span className="flex max-w-56 flex-wrap gap-1 whitespace-normal">
          {s.permitted_uses.map((u) => (
            <Badge key={u} variant="outline" className="font-normal">
              {humanise(u)}
            </Badge>
          ))}
        </span>
      ) : (
        <span className="text-xs">None</span>
      ),
      fetched: <DateTime value={s.fetched_at} />,
      kept: <DateTime value={s.retain_until} relative={false} />,
    },
  }));

  return (
    <>
      <BackLink href="/search">Search</BackLink>
      <PageHeader
        title={b.display_name}
        description={[industryName(b.industry_key), location].filter(Boolean).join(" · ")}
        meta={
          <>
            {order ? <OrderStatusBadge status={order.status} /> : <StatusBadge tone={toneForStatus(b.status)}>{humanise(b.status)}</StatusBadge>}
            {rated ? (
              <span className="inline-flex items-center gap-1.5">
                <RatingPopover businessId={b.id} name={b.display_name} rating={rated.rating} count={rated.review_count} provider={rated.provider_key} />
                <span className="text-xs text-foreground-lighter">via {rated.provider_key}</span>
              </span>
            ) : null}
            {orders && orders.length > 0 ? (
              <Badge variant="outline">
                {orders.length} order{orders.length === 1 ? "" : "s"}
              </Badge>
            ) : null}
            {pendingCandidates > 0 ? <StatusBadge tone="warning">{pendingCandidates} possible duplicate(s)</StatusBadge> : null}
          </>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {orderLink ? <CopyButton value={orderLink} label="Copy order link" /> : null}
            {writeTo ? (
              <Button asChild size="sm" variant="outline">
                <a href={`mailto:${writeTo}`}>
                  <MailIcon /> Write email
                </a>
              </Button>
            ) : null}
            {canCall && b.status === "active" ? <LogCallDialog businessId={b.id} /> : null}
            {canManage && b.status === "active" ? (
              <BusinessRecordActions businessId={b.id} businessName={b.display_name} providerKeys={providerKeys} />
            ) : null}
          </div>
        }
      />

      {detail.merged_into ? (
        <Alert>
          <GitMergeIcon />
          <AlertTitle>Merged</AlertTitle>
          <AlertDescription>
            <span>
              This record was merged into{" "}
              <Link href={`/businesses/${detail.merged_into.id}`} className="text-brand-link hover:underline">
                {detail.merged_into.display_name}
              </Link>
              . It is kept for history only.
            </span>
          </AlertDescription>
        </Alert>
      ) : null}

      {orders && orders.length > 1 ? (
        <nav aria-label="Orders" className="flex flex-wrap gap-2">
          {orders.map((o) => {
            const active = o.id === order?.id;
            return (
              <Link
                key={o.id}
                href={`/businesses/${b.id}?order=${o.id}`}
                scroll={false}
                aria-current={active ? "page" : undefined}
                className={
                  active
                    ? "rounded-lg border border-brand/40 bg-card px-3 py-1.5 text-[13px] font-medium text-foreground shadow-card"
                    : "rounded-lg border bg-surface-100 px-3 py-1.5 text-[13px] text-foreground-lighter hover:text-foreground"
                }
              >
                <span className="tabular-nums">{o.order_label}</span>
                <span className="text-foreground-lighter">
                  {" "}
                  · {o.item_count} review{o.item_count === 1 ? "" : "s"}
                  {o.is_test ? " · test" : ""}
                </span>
              </Link>
            );
          })}
        </nav>
      ) : null}

      <DetailLayout
        main={
          file ? (
            <>
              <OrderSummaryCard file={file} statusUrl={base ? `${base}/status/${file.order.status_token}` : null} can={orderPermissions} />
              <OrderedReviewsCard file={file} can={orderPermissions} />
              <GoogleReportsCard file={file} can={orderPermissions} names={contactNames} googleEmails={googleEmails} />
              <OrderInvoicesCard file={file} can={orderPermissions} />
            </>
          ) : (
            <SectionCard title="Orders" icon={ShoppingCartIcon}>
              <EmptyState
                icon={ShoppingCartIcon}
                className="py-8"
                title={canOrders ? "No orders yet" : "You cannot see orders"}
                description={
                  canOrders
                    ? orderLink
                      ? "Send the business its personal order link. Orders placed there appear here."
                      : "Turn on the order page and set the website address in Settings → Email to get the order link."
                    : undefined
                }
                action={orderLink ? <CopyButton value={orderLink} label="Copy order link" /> : undefined}
              />
            </SectionCard>
          )
        }
        side={
          <>
            <CustomerContactCard order={order} businessPhone={b.phone_e164} website={b.website_domain} />
            {canOrders || emails ? <MarketingCard visits={visits} emails={emails} /> : null}
            {file ? (
              <DocumentsCard
                base={base}
                token={file.order.status_token}
                orderId={file.order.id}
                orderLabel={file.order.order_label}
                documents={file.documents}
                canManage={orderPermissions.manageOrders}
              />
            ) : null}
            <HistoryCard
              businessId={b.id}
              calls={calls}
              notes={notes}
              emails={emails ?? []}
              orders={orders ?? []}
              reports={file?.reports ?? []}
              items={file?.items ?? []}
              names={contactNames}
              canNote={canNote && b.status === "active"}
            />
          </>
        }
      />

      <SectionHeading
        title="Lead and listing"
        description="The business record behind the customer: identity, contacts and consent, its Google listing and review analysis."
      />

      <DetailLayout
        main={
          <>
            <SectionCard
              title="Record"
              icon={Building2Icon}
              description="Contact details are business listing data, not consent to contact. Consent is recorded separately before any outreach."
            >
              <DetailGrid>
                <DetailItem label="Street" icon={MapPinIcon}>
                  {b.street ?? "—"}
                </DetailItem>
                <DetailItem label="Phone" icon={PhoneIcon}>
                  <span className="font-mono">{b.phone_e164 ?? "—"}</span>
                </DetailItem>
                <DetailItem label="Website" icon={GlobeIcon}>
                  {b.website_domain ?? "—"}
                </DetailItem>
                <DetailItem label="ABN" icon={LandmarkIcon}>
                  {detail.legal_entity ? (
                    <>
                      <span className="font-mono">{detail.legal_entity.abn}</span>
                      {detail.legal_entity.legal_name ? ` · ${detail.legal_entity.legal_name}` : ""}
                      {detail.legal_entity.is_synthetic ? (
                        <span className="text-foreground-lighter"> (synthetic, not a registered ABN)</span>
                      ) : null}
                    </>
                  ) : (
                    "—"
                  )}
                </DetailItem>
                <DetailItem label="Industry" icon={FactoryIcon}>
                  {industryName(b.industry_key)}
                </DetailItem>
                <DetailItem label="Source" icon={DatabaseIcon}>
                  {humanise(b.source)}
                </DetailItem>
                {detail.parent ? (
                  <DetailItem label="Part of" icon={NetworkIcon}>
                    <Link href={`/businesses/${detail.parent.id}`} className="text-brand-link hover:underline">
                      {detail.parent.display_name}
                    </Link>
                  </DetailItem>
                ) : null}
                <DetailItem label="Categories" icon={TagsIcon} className="sm:col-span-2 lg:col-span-3">
                  {b.categories.length ? (
                    <span className="flex flex-wrap gap-1.5">
                      {b.categories.map((c) => (
                        <Badge key={c} variant="outline" className="font-normal">
                          {c}
                        </Badge>
                      ))}
                    </span>
                  ) : (
                    "—"
                  )}
                </DetailItem>
                <DetailItem label="First seen" icon={CalendarPlusIcon}>
                  <DateTime value={b.first_seen_at} />
                </DetailItem>
                <DetailItem label="Last seen" icon={EyeIcon}>
                  <DateTime value={b.last_seen_at} />
                </DetailItem>
                <DetailItem label="Last refreshed" icon={RefreshCwIcon}>
                  <DateTime value={b.last_refreshed_at} />
                </DetailItem>
              </DetailGrid>
            </SectionCard>

            {detail.candidates.length > 0 ? (
              <section className="space-y-3">
                <SectionHeading title="Possible duplicates" description="Pairs scored between the review and automatic-link thresholds wait for a person." />
                <DataTable
                  noun="pairs"
                  searchPlaceholder="Name, suburb, phone, website or ABN"
                  columns={[
                    { key: "other", header: "Other record", sortable: true },
                    { key: "why", header: "Why", format: "number", summary: "avg" },
                    { key: "status", header: "Decision", hidden: true },
                    { key: "suggested", header: "Suggested", format: "date", hidden: true },
                    ...(canManage ? [{ key: "decide", header: "Decide", align: "right" as const, srOnlyHeader: true }] : []),
                  ]}
                  facets={
                    candidateStatuses.length > 1
                      ? [
                          {
                            key: "status",
                            label: "Decision",
                            allLabel: "Any decision",
                            options: candidateStatuses.map((v) => ({ value: v, label: v === "pending" ? "Waiting for a decision" : humanise(v) })),
                          },
                        ]
                      : []
                  }
                  rows={candidateRows}
                  defaultSort={{ key: "why", dir: "desc" }}
                  pageSize={10}
                />
              </section>
            ) : null}

            {contacts ? (
              <section className="space-y-3">
                <SectionHeading
                  title="Contacts and marketing eligibility"
                  description="Eligibility is checked again immediately before every commercial email. Missing or uncertain consent blocks sending."
                />
                <ContactsPanel
                  businessId={b.id}
                  contacts={contacts}
                  canManage={can(org, "contacts.manage") && b.status === "active"}
                  canVerify={can(org, "compliance.manage")}
                  names={contactNames}
                  website={b.website_domain}
                  emailLookup={emailLookup}
                  lookupsEnabled={outreachPolicy?.allow_website_lookups ?? false}
                  isSynthetic={b.is_synthetic}
                />
              </section>
            ) : null}

            <SectionCard
              title="Google listing"
              icon={MapPinIcon}
              description="The business's Google place ID (the only Google value kept) and, once linked, its live rating and reviews on request."
            >
              <PlaceLinkSection
                businessId={b.id}
                link={placeLink}
                placeId={detail.identifiers.find((i) => i.kind === "place_id")?.value ?? null}
                canManage={canManage && b.status === "active"}
                canViewLive={can(org, "reviews.read")}
              />
            </SectionCard>

            {reviews ? (
              <ReviewIntelligenceCard
                businessId={b.id}
                data={reviews}
                opportunityId={opportunityId}
                canAnalyse={can(org, "reviews.analyse") && b.status === "active"}
                canVerify={can(org, "reviews.verify") && b.status === "active"}
              />
            ) : null}

            <section className="space-y-3">
              <SectionHeading
                title="Provider snapshots"
                description="What each provider returned, kept only for the provider's permitted retention period and used only for its permitted purposes."
              />
              <DataTable
                noun="snapshots"
                searchPlaceholder="Provider, capability or use"
                columns={[
                  { key: "provider", header: "Provider", sortable: true },
                  { key: "rating", header: "Rating", format: "number", summary: "avg" },
                  { key: "reviews", header: "Reviews", align: "right", format: "count", hidden: true },
                  { key: "completeness", header: "Completeness", hideBelow: "md" },
                  { key: "uses", header: "Permitted uses", hideBelow: "lg" },
                  { key: "fetched", header: "Fetched", format: "date" },
                  { key: "kept", header: "Kept until", hideBelow: "md", format: "date" },
                ]}
                facets={[
                  ...(snapshotProviders.length > 1
                    ? [{ key: "provider", label: "Provider", allLabel: "Any provider", options: snapshotProviders.map((v) => ({ value: v, label: v })) }]
                    : []),
                  ...(snapshotCapabilities.length > 1
                    ? [
                        {
                          key: "capability",
                          label: "Capability",
                          allLabel: "Any capability",
                          options: snapshotCapabilities.map((v) => ({ value: v, label: humanise(v) })),
                        },
                      ]
                    : []),
                  ...(snapshotCompleteness.length > 1
                    ? [
                        {
                          key: "completeness",
                          label: "Completeness",
                          allLabel: "Any completeness",
                          options: snapshotCompleteness.map((v) => ({ value: v, label: humanise(v) })),
                        },
                      ]
                    : []),
                ]}
                rows={snapshotRows}
                defaultSort={{ key: "fetched", dir: "desc" }}
                pageSize={10}
                empty={<EmptyState icon={CameraIcon} className="py-8" title="No snapshots inside their retention period" />}
              />
            </section>
          </>
        }
        side={
          <>
            <SectionCard title="Identifiers" icon={FingerprintIcon} description="How this record is recognised across providers. Matching uses these first.">
              {detail.identifiers.length === 0 ? (
                <p className="text-sm text-foreground-lighter">No identifiers.</p>
              ) : (
                <ul className="-my-1 divide-y">
                  {detail.identifiers.map((i) => (
                    <li key={`${i.kind}:${i.namespace}:${i.value}`} className="space-y-0.5 py-2.5">
                      <div className="flex items-baseline justify-between gap-2 text-xs">
                        <span className="font-medium text-foreground">
                          {humanise(i.kind)}
                          {i.namespace ? <span className="font-normal text-foreground-lighter"> · {i.namespace}</span> : null}
                        </span>
                        <span className="shrink-0 text-foreground-lighter">
                          {i.match_rule ? humanise(i.match_rule) : humanise(i.source)}
                          {i.match_confidence !== null && i.match_confidence < 1 ? ` (${i.match_confidence.toFixed(2)})` : ""}
                        </span>
                      </div>
                      <div className="truncate font-mono text-xs text-foreground-light" title={i.value}>
                        {i.value}
                      </div>
                    </li>
                  ))}
                </ul>
              )}
              {detail.identifiers.some((i) => i.namespace.startsWith("dataset_")) ? (
                <p className="mt-2 border-t pt-2 text-[11px] text-foreground-lighter">
                  {detail.identifiers.some((i) => i.namespace === "dataset_osm") ? (
                    <>
                      Contains data from{" "}
                      <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer" className="hover:underline">
                        © OpenStreetMap contributors
                      </a>{" "}
                      (ODbL).{" "}
                    </>
                  ) : null}
                  {detail.identifiers.some((i) => i.namespace === "dataset_abr") ? "Contains ABN Bulk Extract data (ABR, CC BY 3.0 AU)." : null}
                </p>
              ) : null}
            </SectionCard>

            <SectionCard title="Locations" icon={MapPinnedIcon}>
              {detail.locations.length === 0 ? (
                <p className="text-sm text-foreground-lighter">No locations recorded.</p>
              ) : (
                <ul className="-my-1 divide-y text-sm">
                  {detail.locations.map((l) => (
                    <li key={l.id} className="flex items-start justify-between gap-3 py-2.5">
                      <span className="flex min-w-0 items-start gap-2">
                        <MapPinIcon className="mt-0.5 size-3.5 shrink-0 text-foreground-lighter" aria-hidden />
                        <span className="min-w-0">
                          {[l.street, l.suburb, l.state, l.postcode].filter(Boolean).join(", ") || "Address withheld"}
                          {l.provider_key ? <span className="block font-mono text-xs text-foreground-lighter">{l.provider_key}</span> : null}
                        </span>
                      </span>
                      {l.is_primary ? <StatusBadge tone="neutral">Primary</StatusBadge> : null}
                    </li>
                  ))}
                </ul>
              )}
            </SectionCard>

            <SectionCard title="Merge history" icon={GitMergeIcon} description="Append-only: merges cannot be edited or deleted.">
              {detail.merge_history.length === 0 ? (
                <p className="text-sm text-foreground-lighter">No merges.</p>
              ) : (
                <Timeline
                  items={detail.merge_history.map((m) => ({
                    id: m.id,
                    icon: GitMergeIcon,
                    tone: m.kept_business_id === b.id ? ("brand" as const) : ("default" as const),
                    title:
                      m.kept_business_id === b.id ? (
                        <>
                          Absorbed{" "}
                          <Link href={`/businesses/${m.merged_business_id}`} className="text-brand-link hover:underline">
                            {m.merged_name ?? "a duplicate"}
                          </Link>
                        </>
                      ) : (
                        <>
                          Merged into{" "}
                          <Link href={`/businesses/${m.kept_business_id}`} className="text-brand-link hover:underline">
                            the kept record
                          </Link>
                        </>
                      ),
                    meta: (
                      <>
                        {humanise(m.method)}
                        {m.score !== null ? ` (${m.score.toFixed(2)})` : ""} · <DateTime value={m.created_at} />
                      </>
                    ),
                    body: m.reason ? <span className="text-xs">{m.reason}</span> : undefined,
                  }))}
                />
              )}
            </SectionCard>

            {detail.children.length > 0 ? (
              <SectionCard title="Branches and franchisees" icon={NetworkIcon}>
                <ul className="-my-1 divide-y text-sm">
                  {detail.children.map((c) => (
                    <li key={c.id} className="py-2.5">
                      <Link href={`/businesses/${c.id}`} className="font-medium text-foreground hover:text-brand-link hover:underline">
                        {c.display_name}
                      </Link>
                      <div className="text-xs text-foreground-lighter">{[c.suburb, c.state].filter(Boolean).join(" ") || "—"}</div>
                    </li>
                  ))}
                </ul>
              </SectionCard>
            ) : null}
          </>
        }
      />
    </>
  );
}
