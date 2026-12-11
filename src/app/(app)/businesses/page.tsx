import { ChevronRightIcon, CopyIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { BusinessFilters } from "@/components/businesses/business-filters";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  decodeBusinessCursor,
  encodeBusinessCursor,
  fetchBusinesses,
  type BusinessFilters as Filters,
} from "@/lib/data/queries";
import { industryName } from "@/lib/discovery/reference";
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
    cursor: pick("cursor"),
  });
  const filters: Filters = {
    q: parsed.q || undefined,
    status: parsed.status,
    synthetic: parsed.synthetic,
    state: parsed.state,
    industry_key: parsed.industry_key,
    cursor: decodeBusinessCursor(parsed.cursor),
  };
  const page = await fetchBusinesses(await createClient(), org.organisation_id, filters);
  const query = (cursor?: string) => {
    const params = new URLSearchParams();
    for (const key of ["q", "status", "synthetic", "state", "industry_key"] as const) {
      const value = filters[key];
      if (value) params.set(key, value);
    }
    if (cursor) params.set("cursor", cursor);
    const s = params.toString();
    return s ? `/businesses?${s}` : "/businesses";
  };

  return (
    <>
      <PageHeader
        title="All Businesses"
        description="Canonical business records, deduplicated across providers. Ratings come from the latest snapshot still inside its retention period."
        actions={
          <Button variant="outline" asChild>
            <Link href="/businesses/duplicates">
              <CopyIcon /> Possible duplicates
            </Link>
          </Button>
        }
      />
      <BusinessFilters filters={filters} />
      <Card>
        <CardContent>
          {page.rows.length === 0 ? (
            <p className="p-4 text-sm text-foreground-light">
              No businesses match. Discovery campaigns add businesses as they run.
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Business</TableHead>
                  <TableHead>Industry</TableHead>
                  <TableHead>Location</TableHead>
                  <TableHead>Contact</TableHead>
                  <TableHead className="text-right">Rating</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>First seen</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {page.rows.map((b) => (
                  <TableRow key={b.id}>
                    <TableCell className="max-w-72 whitespace-normal">
                      <div className="flex flex-wrap items-center gap-2">
                        <Link href={`/businesses/${b.id}`} className="font-medium text-brand-link hover:underline">
                          {b.display_name}
                        </Link>
                        <SyntheticBadge synthetic={b.is_synthetic} />
                      </div>
                      {b.structure !== "independent" ? (
                        <div className="text-xs text-foreground-lighter">{humanise(b.structure)}</div>
                      ) : null}
                    </TableCell>
                    <TableCell>{industryName(b.industry_key)}</TableCell>
                    <TableCell>
                      {[b.suburb, b.state, b.postcode].filter(Boolean).join(" ") || "—"}
                    </TableCell>
                    <TableCell className="text-xs">
                      <div className="font-mono">{b.phone_e164 ?? "—"}</div>
                      <div className="text-foreground-light">{b.website_domain ?? ""}</div>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {b.rating === null ? (
                        "—"
                      ) : (
                        <>
                          {b.rating.toFixed(1)} <span className="text-foreground-light">({b.review_count ?? 0})</span>
                        </>
                      )}
                      {b.snapshot_provider_key ? (
                        <div className="text-xs text-foreground-lighter">via {b.snapshot_provider_key}</div>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      <StatusBadge tone={toneForStatus(b.status)}>{humanise(b.status)}</StatusBadge>
                      {b.pending_candidates > 0 ? (
                        <div className="mt-1 text-xs text-warning">{b.pending_candidates} possible duplicate(s)</div>
                      ) : null}
                    </TableCell>
                    <TableCell>
                      <DateTime value={b.first_seen_at} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
      <div className="flex justify-end gap-2">
        {filters.cursor ? (
          <Button variant="outline" asChild>
            <Link href={query()}>First page</Link>
          </Button>
        ) : null}
        {page.next_cursor ? (
          <Button variant="outline" asChild>
            <Link href={query(encodeBusinessCursor(page.next_cursor))}>
              Next page <ChevronRightIcon />
            </Link>
          </Button>
        ) : null}
      </div>
    </>
  );
}
