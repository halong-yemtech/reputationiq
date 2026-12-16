import {
  ArrowUpDownIcon,
  Building2Icon,
  CopyIcon,
  GlobeIcon,
  LayersIcon,
  MailIcon,
  MessageSquareIcon,
  MilestoneIcon,
  PhoneIcon,
  StarIcon,
  TagIcon,
  TriangleAlertIcon,
  type LucideIcon,
} from "lucide-react";
import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import { BusinessOverviewTiles, BusinessOverviewTilesSkeleton } from "@/components/businesses/business-overview";
import { EnrichmentBadges } from "@/components/businesses/enrichment-badges";
import { FindMissingEmailsButton } from "@/components/businesses/find-missing-emails-button";
import { StageBadge } from "@/components/businesses/stage-badge";
import { StageFilter, StageFilterFallback } from "@/components/businesses/stage-filter";
import { AccessDenied } from "@/components/common/access-denied";
import { EmptyState } from "@/components/common/empty-state";
import { ListAnalysis, preloadListStatistics } from "@/components/common/list-statistics";
import { PageHeader } from "@/components/common/page-header";
import { PageNumberPager } from "@/components/common/page-number-pager";
import { Pager } from "@/components/common/pager";
import { SelectableRow, SelectionScope } from "@/components/common/selectable";
import { SortableHead } from "@/components/common/sortable-head";
import { ClearListFilters, ColumnFilter, HeaderSearch, type ColumnFilterGroup } from "@/components/common/table-header-controls";
import { TablePreferences, TablePreferencesMenu, type TableColumnOption } from "@/components/common/table-preferences";
import { ViewToggle } from "@/components/common/view-toggle";
import { Button } from "@/components/ui/button";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { BUSINESS_PAGE_SIZES, LOW_RATING, fetchOutreachPolicy, type BusinessFilters as Filters } from "@/lib/data/queries";
import { AU_STATES, INDUSTRIES, industryName } from "@/lib/discovery/reference";
import { createClient } from "@/lib/supabase/server";
import { parseTablePreferences, tablePreferenceCookie } from "@/lib/table-preferences";
import { cn } from "@/lib/utils";
import { businessFiltersSchema } from "@/lib/validation/schemas";
import { can, requireOrganisation } from "@/server/auth/session";
import {
  BusinessCard,
  BusinessCell,
  EmailsCell,
  PhonesCell,
  RatingCell,
  ReviewsCell,
  WebsiteCell,
  enrichment,
  isLowRated,
} from "./cells";
import { loadBusinessList, type BusinessList } from "./load";

export const metadata: Metadata = { title: "All Businesses" };

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const ANY = "any";

/** Header cells stay at the top of the table's own scroll area. */
const HEAD = "sticky top-0 z-20 h-10 bg-surface-100";
/** The Business column stays at the left while the table scrolls sideways. */
const PINNED = "sticky left-0 shadow-[inset_-1px_0_0_var(--color-border)]";
const COLUMN_COUNT = 9;
/** The list's own scroll area: below the page on small screens, the rest of the window on large ones. */
const SCROLL_AREA = "scrollbar-thin max-h-[75svh] overflow-auto page-fit:max-h-none page-fit:min-h-0 page-fit:flex-1";
const FILTER_PARAMS = ["q", "state", "industry_key", "status", "synthetic", "sort", "dir", "rating", "negative", "email", "website", "site", "stage"];

/** Columns a person may hide from the Columns menu (Business always shows). */
const HIDEABLE_COLUMNS: TableColumnOption[] = [
  { key: "stage", label: "Stage" },
  { key: "rating", label: "Rating" },
  { key: "reviews", label: "Reviews" },
  { key: "enrichment", label: "Enrichment" },
  { key: "industry", label: "Industry" },
  { key: "phones", label: "Phones" },
  { key: "website", label: "Website" },
  { key: "emails", label: "Emails" },
];

const STATUS_GROUP: ColumnFilterGroup = {
  param: "status",
  label: "Status",
  allLabel: "Active",
  defaultValue: "active",
  options: [
    { value: "active", label: "Active" },
    { value: "merged", label: "Merged" },
    { value: "archived", label: "Archived" },
    { value: "all", label: "Any status" },
  ],
};
const RECORD_TYPE_GROUP: ColumnFilterGroup = {
  param: "synthetic",
  label: "Record type",
  allLabel: "Real and synthetic",
  options: [
    { value: "real", label: "Real only" },
    { value: "synthetic", label: "Synthetic only" },
  ],
};
const INDUSTRY_GROUP: ColumnFilterGroup = {
  param: "industry_key",
  label: "Industry",
  allLabel: "All industries",
  options: INDUSTRIES.map((i) => ({ value: i.key, label: i.name })),
};
const STATE_GROUP: ColumnFilterGroup = {
  param: "state",
  label: "State",
  allLabel: "All states",
  options: AU_STATES.map((st) => ({ value: st.code, label: st.name })),
};
const RATING_GROUP: ColumnFilterGroup = {
  param: "rating",
  label: "Rating",
  allLabel: "Any rating",
  options: [
    { value: "low", label: `Low (below ${LOW_RATING})` },
    { value: "mid", label: `${LOW_RATING} to 3.9` },
    { value: "good", label: "4.0 to 4.4" },
    { value: "top", label: "4.5 and above" },
    { value: "none", label: "No rating" },
  ],
};
const NEGATIVE_GROUP: ColumnFilterGroup = {
  param: "negative",
  label: "Low-rated reviews retrieved",
  allLabel: "Any",
  options: [
    { value: "yes", label: "Has 1–2★ reviews" },
    { value: "no", label: "No 1–2★ reviews" },
  ],
};
const EMAIL_GROUP: ColumnFilterGroup = {
  param: "email",
  label: "Email",
  allLabel: "With or without",
  options: [
    { value: "yes", label: "Has an email" },
    { value: "no", label: "No email" },
  ],
};
const WEBSITE_GROUP: ColumnFilterGroup = {
  param: "website",
  label: "Website",
  allLabel: "With or without",
  options: [
    { value: "yes", label: "Has a website" },
    { value: "no", label: "No website" },
  ],
};
const SITE_GROUP: ColumnFilterGroup = {
  param: "site",
  label: "Website check",
  allLabel: "Any result",
  options: [
    { value: "active", label: "Site active", color: "var(--color-success)" },
    { value: "inactive", label: "Site inactive (any reason)", color: "var(--color-warning)" },
    { value: "not_found", label: "Domain not found", color: "var(--color-destructive)" },
    { value: "unknown", label: "Not checked", color: "var(--color-foreground-lighter)" },
  ],
};
const SORT_GROUPS: ColumnFilterGroup[] = [
  {
    param: "sort",
    label: "Order by",
    allLabel: "Date added",
    defaultValue: "created",
    options: [
      { value: "created", label: "Date added" },
      { value: "name", label: "Name" },
      { value: "rating", label: "Rating" },
      { value: "first_seen", label: "First seen" },
    ],
  },
  {
    param: "dir",
    label: "Direction",
    allLabel: "Usual direction",
    options: [
      { value: "asc", label: "Ascending" },
      { value: "desc", label: "Descending" },
    ],
  },
];

type Access = { contacts: boolean; reviews: boolean };

export default async function BusinessesPage(props: PageProps<"/businesses">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "businesses.read")) return <AccessDenied permission="businesses.read" />;

  const raw = await props.searchParams;
  const pick = (key: string) => {
    const v = first(raw[key])?.trim();
    return v && v !== ANY ? v : undefined;
  };
  const parsed = businessFiltersSchema.parse({
    q: pick("q"),
    status: pick("status"),
    synthetic: pick("synthetic"),
    state: pick("state"),
    industry_key: pick("industry_key"),
    sort: pick("sort"),
    dir: pick("dir"),
    cursor: pick("cursor"),
    rating: pick("rating"),
    negative: pick("negative"),
    email: pick("email"),
    website: pick("website"),
    site: pick("site"),
    stage: pick("stage"),
  });
  const contacts = can(org, "contacts.read");
  const reviews = can(org, "reviews.read");
  const filters: Omit<Filters, "cursor"> = {
    q: parsed.q || undefined,
    status: parsed.status,
    synthetic: parsed.synthetic,
    state: parsed.state,
    industry_key: parsed.industry_key,
    sort: parsed.sort,
    dir: parsed.dir,
    rating: parsed.rating,
    // Filters on data the person may not read are dropped rather than refused.
    negative: reviews ? parsed.negative : undefined,
    email: contacts ? parsed.email : undefined,
    website: parsed.website,
    site: parsed.site,
    stage: parsed.stage,
  };
  const view = pick("view") === "cards" ? "cards" : "table";
  const statFilters = {
    q: filters.q,
    status: filters.status,
    synthetic: filters.synthetic,
    state: filters.state,
    industry_key: filters.industry_key,
    rating: filters.rating,
    negative: filters.negative,
    email: filters.email,
    website: filters.website,
    site: filters.site,
    stage: filters.stage,
  };
  // Statistics load beside the list rather than after it (and, with a stage chosen, the counts for the Stage filter).
  preloadListStatistics("businesses", org.organisation_id, statFilters);
  if (filters.stage) preloadListStatistics("businesses", org.organisation_id, { ...statFilters, stage: undefined });
  const client = await createClient();
  // The Find missing emails button needs to know whether an owner has turned website lookups on.
  const lookupPolicyPromise = can(org, "contacts.manage") ? fetchOutreachPolicy(client, org.organisation_id).catch(() => null) : null;
  const list = await loadBusinessList(
    client,
    org.organisation_id,
    filters,
    { page: raw.page, size: pick("size"), cursor: parsed.cursor, view: view === "cards" ? "cards" : undefined },
    { contacts, reviews },
  );
  const lookupPolicy = await lookupPolicyPromise;
  const prefs = parseTablePreferences((await cookies()).get(tablePreferenceCookie("businesses"))?.value);
  const filtering = Boolean(
    filters.q ||
      filters.state ||
      filters.industry_key ||
      filters.synthetic ||
      filters.rating ||
      filters.negative ||
      filters.email ||
      filters.website ||
      filters.site ||
      filters.stage ||
      (filters.status && filters.status !== "active"),
  );
  const access = { contacts, reviews };
  const stageFilter = (text?: string) => (
    <Suspense key={JSON.stringify({ ...statFilters, stage: undefined })} fallback={<StageFilterFallback text={text} />}>
      <StageFilter orgId={org.organisation_id} filters={statFilters} text={text} />
    </Suspense>
  );
  const empty = (
    <EmptyState
      icon={Building2Icon}
      title={filtering ? "No businesses match these filters" : "No businesses yet"}
      description={filtering ? "Try a shorter search or remove a filter." : "Discovery campaigns add businesses as they run."}
      action={
        !filtering ? (
          <Button variant="outline" asChild>
            <Link href="/discovery">Go to Business Discovery</Link>
          </Button>
        ) : null
      }
    />
  );

  return (
    // data-page-fill: on large screens the page fits the window and only the list scrolls (see the app layout).
    <div data-page-fill className="flex flex-col gap-3 page-fit:h-full page-fit:min-h-0">
      <PageHeader
        compact
        icon={Building2Icon}
        title="All Businesses"
        description={
          <>
            {list.total !== null && list.total !== undefined ? (
              <>
                <span className="font-medium text-foreground tabular-nums">
                  {list.total.toLocaleString("en-AU")}
                  {list.totalCapped ? "+" : ""}
                </span>{" "}
                {filtering ? "matching" : (filters.status ?? "active")} businesses ·{" "}
              </>
            ) : null}
            Figures below cover the whole list, not just this page
          </>
        }
        actions={
          <>
            <ClearListFilters params={FILTER_PARAMS} />
            <Suspense key={JSON.stringify(statFilters)} fallback={null}>
              <ListAnalysis list="businesses" orgId={org.organisation_id} filtered={filtering} filters={statFilters} size="sm" />
            </Suspense>
            <ViewToggle value={view} />
            {lookupPolicy ? <FindMissingEmailsButton organisationId={org.organisation_id} enabled={lookupPolicy.allow_website_lookups} /> : null}
            <Button variant="outline" size="sm" asChild>
              <Link href="/businesses/duplicates">
                <CopyIcon /> Possible duplicates
              </Link>
            </Button>
          </>
        }
      >
        <Suspense key={JSON.stringify(statFilters)} fallback={<BusinessOverviewTilesSkeleton />}>
          <BusinessOverviewTiles orgId={org.organisation_id} filters={statFilters} />
        </Suspense>
      </PageHeader>
      <section
        aria-label="Businesses"
        className="flex flex-col overflow-hidden rounded-xl border bg-card shadow-card page-fit:min-h-0 page-fit:flex-1"
      >
        <TablePreferences id="businesses" columns={HIDEABLE_COLUMNS} initial={prefs}>
        {list.needsMigration ? (
          <p role="status" className="flex shrink-0 items-center gap-2 border-b bg-warning/10 px-4 py-2 text-xs text-warning">
            <TriangleAlertIcon className="size-3.5 shrink-0" aria-hidden />
            Sorting by rating and the rating, review, email, website and stage filters need the latest database update. This list is not
            filtered or sorted by them yet.
          </p>
        ) : null}
        <SelectionScope>
          {view === "cards" ? (
            <CardsView list={list} empty={empty} access={access} stageFilter={stageFilter("Stage")} />
          ) : (
            <TableView list={list} empty={empty} access={access} stageFilter={stageFilter()} />
          )}
        </SelectionScope>
        <div className="shrink-0 border-t bg-surface-75 px-4 py-2">
          {list.paging.mode === "pages" ? (
            <PageNumberPager
              page={list.paging.page}
              pageCount={list.paging.pageCount}
              pageSize={list.paging.pageSize}
              sizes={BUSINESS_PAGE_SIZES}
              total={list.total}
              capped={list.totalCapped}
              shown={list.rows.length}
              noun="businesses"
              tools={view === "table" ? <TablePreferencesMenu /> : null}
            />
          ) : (
            <Pager
              total={list.total}
              capped={list.totalCapped}
              pageSize={list.paging.pageSize}
              shown={list.rows.length}
              nextHref={list.paging.nextHref}
              noun="businesses"
            />
          )}
          {list.extrasFailed ? (
            <p className="mt-1 text-xs text-warning">Street, ABN, contacts and retrieved reviews could not be loaded for this page. Reload to try again.</p>
          ) : null}
        </div>
        </TablePreferences>
      </section>
    </div>
  );
}

function TableView({ list, empty, access, stageFilter }: { list: BusinessList; empty: ReactNode; access: Access; stageFilter: ReactNode }) {
  return (
    <Table
      containerClassName={cn("@container/table", SCROLL_AREA)}
      className="w-max min-w-full border-separate border-spacing-0 [&_tbody_tr:last-child_td]:border-b-0 [&_td]:border-b [&_th]:border-b [&_th]:border-border-strong"
    >
      <TableHeader>
        <TableRow>
          <SortableHead
            sort="name"
            defaultSort="created"
            firstDir="asc"
            className={cn(HEAD, PINNED, "z-30")}
            extra={
              <>
                <HeaderSearch
                  placeholder="Name, phone, ABN…"
                  label="Search businesses by name, phone, website, postcode or ABN"
                  className="w-44"
                />
                <ColumnFilter label="Business status, record type and state" groups={[STATUS_GROUP, RECORD_TYPE_GROUP, STATE_GROUP]} />
              </>
            }
          >
            <HeadLabel icon={Building2Icon}>Business</HeadLabel>
          </SortableHead>
          <TableHead data-col="stage" className={HEAD}>
            <div className="flex items-center gap-1.5" title="How far our work with the business has come, from the first email to becoming a client.">
              <HeadLabel icon={MilestoneIcon}>Stage</HeadLabel>
              {stageFilter}
            </div>
          </TableHead>
          <SortableHead
            sort="rating"
            defaultSort="created"
            firstDir="asc"
            col="rating"
            className={HEAD}
            extra={
              <ColumnFilter label="Rating" showValue groups={access.reviews ? [RATING_GROUP, NEGATIVE_GROUP] : [RATING_GROUP]} />
            }
          >
            <HeadLabel icon={StarIcon}>Rating</HeadLabel>
          </SortableHead>
          <TableHead data-col="reviews" className={cn(HEAD, "text-right")}>
            <HeadLabel icon={MessageSquareIcon}>Reviews</HeadLabel>
          </TableHead>
          <TableHead data-col="enrichment" className={HEAD}>
            <HeadLabel icon={LayersIcon}>Enrichment</HeadLabel>
          </TableHead>
          <TableHead data-col="industry" className={HEAD}>
            <div className="flex items-center gap-1.5">
              <HeadLabel icon={TagIcon}>Industry</HeadLabel>
              <ColumnFilter label="Industry" showValue groups={[INDUSTRY_GROUP]} />
            </div>
          </TableHead>
          <TableHead data-col="phones" className={HEAD}>
            <HeadLabel icon={PhoneIcon}>Phones</HeadLabel>
          </TableHead>
          <TableHead data-col="website" className={HEAD}>
            <div className="flex items-center gap-1.5">
              <HeadLabel icon={GlobeIcon}>Website</HeadLabel>
              <ColumnFilter label="Website and website check" showValue groups={[WEBSITE_GROUP, SITE_GROUP]} />
            </div>
          </TableHead>
          <TableHead data-col="emails" className={HEAD}>
            <div className="flex items-center gap-1.5">
              <HeadLabel icon={MailIcon}>Emails</HeadLabel>
              {access.contacts ? <ColumnFilter label="Email" showValue groups={[EMAIL_GROUP]} /> : null}
            </div>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {list.rows.length === 0 ? (
          <TableRow className="hover:bg-transparent">
            <TableCell colSpan={COLUMN_COUNT} className="p-0">
              {/* As wide as the visible table, so the message stays in view however wide the columns are. */}
              <div className="sticky left-0 w-[100cqw]">{empty}</div>
            </TableCell>
          </TableRow>
        ) : null}
        {list.rows.map((b) => {
          const x = b.extra;
          return (
            <SelectableRow
              key={b.id}
              id={b.id}
              href={`/businesses/${b.id}`}
              data-low={isLowRated(b) ? "true" : undefined}
              className="group"
            >
              <TableCell data-open-record className={cn(PINNED, "z-10 bg-card group-hover:bg-surface-100")}>
                <BusinessCell business={b} />
              </TableCell>
              <TableCell data-col="stage">
                <StageBadge stage={b.stage} />
              </TableCell>
              <TableCell data-col="rating">
                <RatingCell business={b} />
              </TableCell>
              <TableCell data-col="reviews">
                <ReviewsCell business={b} />
              </TableCell>
              <TableCell data-col="enrichment">
                <EnrichmentBadges items={enrichment(b)} />
              </TableCell>
              <TableCell data-col="industry">{industryName(b.industry_key)}</TableCell>
              <TableCell data-col="phones">
                <PhonesCell business={b} extra={x} />
              </TableCell>
              <TableCell data-col="website">
                <WebsiteCell business={b} />
              </TableCell>
              <TableCell data-col="emails">
                <EmailsCell extra={x} />
              </TableCell>
            </SelectableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

function HeadLabel({ icon: Icon, children }: { icon: LucideIcon; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-wide uppercase">
      <Icon className="size-3.5 opacity-70" aria-hidden />
      {children}
    </span>
  );
}

function CardsView({ list, empty, access, stageFilter }: { list: BusinessList; empty: ReactNode; access: Access; stageFilter: ReactNode }) {
  return (
    <>
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b bg-surface-100 px-3 py-2">
        <HeaderSearch placeholder="Name, phone, ABN…" label="Search businesses by name, phone, website, postcode or ABN" className="w-56" />
        <ColumnFilter label="Business status, record type and state" text="Status" groups={[STATUS_GROUP, RECORD_TYPE_GROUP, STATE_GROUP]} />
        {stageFilter}
        <ColumnFilter label="Industry" text="Industry" showValue groups={[INDUSTRY_GROUP]} />
        <ColumnFilter label="Rating" text="Rating" showValue groups={access.reviews ? [RATING_GROUP, NEGATIVE_GROUP] : [RATING_GROUP]} />
        <ColumnFilter
          label="Website, website check and email"
          text="Contact"
          groups={access.contacts ? [WEBSITE_GROUP, SITE_GROUP, EMAIL_GROUP] : [WEBSITE_GROUP, SITE_GROUP]}
        />
        <span className="ml-auto inline-flex items-center gap-1.5 text-xs text-foreground-lighter">
          <ArrowUpDownIcon className="size-3.5" aria-hidden />
          <ColumnFilter label="Order" text="Order" showValue groups={SORT_GROUPS} />
        </span>
      </div>
      <div className={SCROLL_AREA}>
        {list.rows.length === 0 ? (
          empty
        ) : (
          <ul className="grid gap-3 p-3 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
            {list.rows.map((b) => (
              <li key={b.id} className="min-w-0">
                <BusinessCard business={b} />
              </li>
            ))}
          </ul>
        )}
      </div>
    </>
  );
}
