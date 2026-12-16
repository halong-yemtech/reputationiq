import { Building2Icon, FolderOpenIcon, ReceiptTextIcon, SearchIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { AccessDenied } from "@/components/common/access-denied";
import { SectionCard } from "@/components/common/detail";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ORDER_STATUS_LABELS } from "@/lib/data/orders";
import { QueryError, searchResultsSchema, type SearchResults } from "@/lib/data/queries";
import { industryName } from "@/lib/discovery/reference";
import { formatAudCents } from "@/lib/money";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Search" };

const LIMIT = 20;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

function ResultList({ children }: { children: ReactNode }) {
  return <ul className="-mx-1 divide-y">{children}</ul>;
}

function ResultItem({ href, title, meta, badges }: { href: string; title: ReactNode; meta?: ReactNode; badges?: ReactNode }) {
  return (
    <li>
      <Link href={href} className="flex flex-wrap items-center justify-between gap-2 rounded-md px-1 py-2.5 hover:bg-surface-100">
        <span className="min-w-0">
          <span className="block font-medium text-brand-link">{title}</span>
          {meta ? <span className="block truncate text-xs text-foreground-lighter">{meta}</span> : null}
        </span>
        {badges ? <span className="flex flex-wrap items-center gap-1">{badges}</span> : null}
      </Link>
    </li>
  );
}

/**
 * Find a customer by anything they might quote on the phone: business or
 * person's name, email, phone, order number (ORD…), invoice number (INV…),
 * payment reference or Google's reference. The database returns only the
 * kinds of record the member may see.
 */
export default async function SearchPage(props: PageProps<"/search">) {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "businesses.read")) return <AccessDenied permission="businesses.read" />;
  const q = (first((await props.searchParams).q) ?? "").trim().slice(0, 100);

  let results: SearchResults | null = null;
  let error: string | null = null;
  if (q.length >= 2) {
    const client = await createClient();
    const { data, error: rpcError } = await client.rpc("search_records", { p_organisation_id: org.organisation_id, p_query: q, p_limit: LIMIT });
    if (rpcError) {
      // Validation messages are written for people; anything else is unexpected.
      if (rpcError.code === "22023" || rpcError.code === "42501") error = rpcError.message;
      else throw new QueryError("search_records", rpcError.code, rpcError.message);
    } else {
      const parsed = searchResultsSchema.safeParse(data);
      if (parsed.success) results = parsed.data;
      else error = "Search returned an unexpected result. Try again.";
    }
  }
  const total = results ? results.businesses.length + results.orders.length + results.invoices.length : 0;

  return (
    <>
      <PageHeader
        title="Search"
        description="Find a customer by business or person's name, email, phone, order number (ORD…), invoice number (INV…), payment reference or Google's reference."
      />
      <form method="get" role="search" className="flex max-w-2xl items-center gap-2">
        <label htmlFor="search-q" className="sr-only">
          Search
        </label>
        <Input id="search-q" name="q" type="search" defaultValue={q} placeholder="Name, email, phone, ORD2026-105, INV-2026-001…" maxLength={100} />
        <Button type="submit">
          <SearchIcon /> Search
        </Button>
      </form>

      {error ? (
        <p className="text-sm text-destructive">{error}</p>
      ) : q.length < 2 ? (
        <EmptyState icon={SearchIcon} title="Search the CRM" description="Type at least two characters. Press Ctrl+K anywhere for quick search." />
      ) : total === 0 ? (
        <EmptyState icon={SearchIcon} title="Nothing found" description={`No business, order or invoice matches “${q}”.`} />
      ) : results ? (
        <div className="grid gap-4 lg:grid-cols-3">
          {results.orders.length > 0 || can(org, "orders.read") ? (
            <SectionCard title="Orders" icon={FolderOpenIcon} description={`${results.orders.length} found${results.orders.length >= LIMIT ? " (first 20)" : ""}`}>
              {results.orders.length === 0 ? (
                <p className="text-sm text-foreground-lighter">No orders match.</p>
              ) : (
                <ResultList>
                  {results.orders.map((o) => (
                    <ResultItem
                      key={o.id}
                      href={`/businesses/${o.business_id}?order=${o.id}`}
                      title={<span className="tabular-nums">{o.label}</span>}
                      meta={[o.business_name, o.contact_name].filter(Boolean).join(" · ")}
                      badges={
                        <>
                          <StatusBadge tone={toneForStatus(o.status)}>{ORDER_STATUS_LABELS[o.status] ?? humanise(o.status)}</StatusBadge>
                          {o.is_test ? <StatusBadge tone="info">Test</StatusBadge> : null}
                        </>
                      }
                    />
                  ))}
                </ResultList>
              )}
            </SectionCard>
          ) : null}
          <SectionCard
            title="Businesses"
            icon={Building2Icon}
            description={`${results.businesses.length} found${results.businesses.length >= LIMIT ? " (first 20)" : ""}`}
          >
            {results.businesses.length === 0 ? (
              <p className="text-sm text-foreground-lighter">No businesses match.</p>
            ) : (
              <ResultList>
                {results.businesses.map((b) => (
                  <ResultItem
                    key={b.id}
                    href={`/businesses/${b.id}`}
                    title={b.display_name}
                    meta={[[b.suburb, b.state].filter(Boolean).join(" "), b.industry_key ? industryName(b.industry_key) : null].filter(Boolean).join(" · ")}
                    badges={b.status !== "active" ? <StatusBadge tone={toneForStatus(b.status)}>{humanise(b.status)}</StatusBadge> : null}
                  />
                ))}
              </ResultList>
            )}
          </SectionCard>
          {results.invoices.length > 0 || can(org, "invoices.read") ? (
            <SectionCard
              title="Invoices"
              icon={ReceiptTextIcon}
              description={`${results.invoices.length} found${results.invoices.length >= LIMIT ? " (first 20)" : ""}`}
            >
              {results.invoices.length === 0 ? (
                <p className="text-sm text-foreground-lighter">No invoices match.</p>
              ) : (
                <ResultList>
                  {results.invoices.map((i) => (
                    <ResultItem
                      key={i.id}
                      href={`/invoices/${i.id}`}
                      title={<span className="tabular-nums">{i.label ?? "Draft invoice"}</span>}
                      meta={`${i.business_name ?? "Unknown customer"} · ${formatAudCents(i.total_cents)}`}
                      badges={<StatusBadge tone={toneForStatus(i.status)}>{humanise(i.status)}</StatusBadge>}
                    />
                  ))}
                </ResultList>
              )}
            </SectionCard>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
