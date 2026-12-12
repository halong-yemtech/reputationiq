import { Building2Icon, CopyIcon, GlobeIcon, MapPinIcon, PhoneIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { EmptyState } from "@/components/common/empty-state";
import { ListStatistics, ListStatisticsSkeleton } from "@/components/common/list-statistics";
import { ListToolbar } from "@/components/common/list-toolbar";
import { PageHeader } from "@/components/common/page-header";
import { Pager } from "@/components/common/pager";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SortableHead } from "@/components/common/sortable-head";
import { RatingPopover } from "@/components/reviews/rating-popover";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  BUSINESS_PAGE_SIZE,
  decodeBusinessCursor,
  encodeBusinessCursor,
  fetchBusinesses,
  type BusinessFilters as Filters,
} from "@/lib/data/queries";
import { AU_STATES, INDUSTRIES, industryName } from "@/lib/discovery/reference";
import { nextPageHref, pageNumber } from "@/lib/paging";
import { createClient } from "@/lib/supabase/server";
import { businessFiltersSchema } from "@/lib/validation/schemas";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "All Businesses" };

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const ANY = "any";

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
  });
  const filters: Filters = {
    q: parsed.q || undefined,
    status: parsed.status,
    synthetic: parsed.synthetic,
    state: parsed.state,
    industry_key: parsed.industry_key,
    sort: parsed.sort,
    dir: parsed.dir,
    cursor: decodeBusinessCursor(parsed.cursor),
  };
  const page = await fetchBusinesses(await createClient(), org.organisation_id, filters);
  const pageNo = filters.cursor ? pageNumber(raw.page) : 1;
  const nextHref = nextPageHref(
    "/businesses",
    {
      q: filters.q,
      status: filters.status,
      synthetic: filters.synthetic,
      state: filters.state,
      industry_key: filters.industry_key,
      sort: filters.sort,
      dir: filters.dir,
    },
    page.next_cursor ? encodeBusinessCursor(page.next_cursor) : null,
    pageNo,
  );
  const filtering = Boolean(filters.q || filters.state || filters.industry_key || filters.synthetic || (filters.status && filters.status !== "active"));

  return (
    <>
      <PageHeader
        title="All Businesses"
        description="Canonical business records, deduplicated across providers. Ratings come from the latest snapshot still inside its retention period."
        meta={
          page.total !== null && page.total !== undefined ? (
            <Badge variant="outline">
              {page.total.toLocaleString("en-AU")}
              {page.total_capped ? "+" : ""} {filtering ? "matching" : (filters.status ?? "active")} businesses
            </Badge>
          ) : null
        }
        actions={
          <Button variant="outline" asChild>
            <Link href="/businesses/duplicates">
              <CopyIcon /> Possible duplicates
            </Link>
          </Button>
        }
      />
      <ListToolbar
        searchPlaceholder="Name, phone, website, postcode or ABN"
        filters={[
          { param: "state", label: "State", allLabel: "All states", options: AU_STATES.map((s) => ({ value: s.code, label: s.name })) },
          { param: "industry_key", label: "Industry", allLabel: "All industries", options: INDUSTRIES.map((i) => ({ value: i.key, label: i.name })) },
          {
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
          },
          {
            param: "synthetic",
            label: "Record type",
            allLabel: "Real and synthetic",
            options: [
              { value: "real", label: "Real only" },
              { value: "synthetic", label: "Synthetic only" },
            ],
          },
        ]}
      />
      <Suspense
        key={JSON.stringify([filters.q, filters.status, filters.synthetic, filters.state, filters.industry_key])}
        fallback={<ListStatisticsSkeleton />}
      >
        <ListStatistics
          list="businesses"
          orgId={org.organisation_id}
          filtered={filtering}
          filters={{
            q: filters.q,
            status: filters.status,
            synthetic: filters.synthetic,
            state: filters.state,
            industry_key: filters.industry_key,
          }}
        />
      </Suspense>
      <Card>
        <CardContent>
          {page.rows.length === 0 ? (
            <EmptyState
              icon={Building2Icon}
              title={filtering ? "No businesses match these filters" : "No businesses yet"}
              description={
                filtering
                  ? "Try a shorter search or remove a filter."
                  : "Discovery campaigns add businesses as they run."
              }
              action={
                !filtering ? (
                  <Button variant="outline" asChild>
                    <Link href="/discovery">Go to Business Discovery</Link>
                  </Button>
                ) : null
              }
            />
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <SortableHead sort="name" defaultSort="created" firstDir="asc">
                    Business
                  </SortableHead>
                  <TableHead className="hidden lg:table-cell">Industry</TableHead>
                  <TableHead>Location</TableHead>
                  <TableHead className="hidden xl:table-cell">Contact</TableHead>
                  <TableHead>Google rating</TableHead>
                  <TableHead>Status</TableHead>
                  <SortableHead sort="first_seen" defaultSort="created" className="hidden md:table-cell">
                    First seen
                  </SortableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {page.rows.map((b) => (
                  <TableRow key={b.id}>
                    <TableCell className="max-w-80 whitespace-normal">
                      <div className="flex items-center gap-3">
                        <span
                          aria-hidden
                          className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-200 text-[11px] font-semibold text-foreground-light"
                        >
                          {b.display_name
                            .split(/\s+/)
                            .slice(0, 2)
                            .map((w) => w[0]?.toUpperCase())
                            .join("")}
                        </span>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <Link href={`/businesses/${b.id}`} className="font-medium text-foreground hover:text-brand-link hover:underline">
                              {b.display_name}
                            </Link>
                            <SyntheticBadge synthetic={b.is_synthetic} />
                          </div>
                          <div className="text-xs text-foreground-lighter lg:hidden">{industryName(b.industry_key)}</div>
                          {b.structure !== "independent" ? (
                            <div className="text-xs text-foreground-lighter">{humanise(b.structure)}</div>
                          ) : null}
                        </div>
                      </div>
                    </TableCell>
                    <TableCell className="hidden lg:table-cell">{industryName(b.industry_key)}</TableCell>
                    <TableCell>
                      <span className="inline-flex items-center gap-1.5">
                        <MapPinIcon className="size-3.5 text-foreground-lighter" aria-hidden />
                        {[b.suburb, b.state, b.postcode].filter(Boolean).join(" ") || "—"}
                      </span>
                    </TableCell>
                    <TableCell className="hidden text-xs xl:table-cell">
                      {b.phone_e164 ? (
                        <div className="flex items-center gap-1.5 font-mono">
                          <PhoneIcon className="size-3 text-foreground-lighter" aria-hidden />
                          {b.phone_e164}
                        </div>
                      ) : null}
                      {b.website_domain ? (
                        <div className="flex items-center gap-1.5 text-foreground-lighter">
                          <GlobeIcon className="size-3" aria-hidden />
                          {b.website_domain}
                        </div>
                      ) : null}
                      {!b.phone_e164 && !b.website_domain ? "—" : null}
                    </TableCell>
                    <TableCell>
                      <RatingPopover businessId={b.id} rating={b.rating} count={b.review_count} provider={b.snapshot_provider_key} />
                      {b.snapshot_provider_key ? (
                        <div className="mt-0.5 text-[11px] text-foreground-lighter">via {b.snapshot_provider_key}</div>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      <StatusBadge tone={toneForStatus(b.status)}>{humanise(b.status)}</StatusBadge>
                      {b.pending_candidates > 0 ? (
                        <div className="mt-1 text-xs text-warning">{b.pending_candidates} possible duplicate(s)</div>
                      ) : null}
                    </TableCell>
                    <TableCell className="hidden md:table-cell">
                      <DateTime value={b.first_seen_at} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
      <Pager
        total={page.total}
        capped={page.total_capped}
        pageSize={BUSINESS_PAGE_SIZE}
        shown={page.rows.length}
        nextHref={nextHref}
        noun="businesses"
      />
    </>
  );
}
