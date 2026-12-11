import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { BusinessRecordActions } from "@/components/businesses/business-record-actions";
import { CandidateActions } from "@/components/businesses/candidate-actions";
import { MatchSignals } from "@/components/businesses/match-signals";
import { ContactsPanel } from "@/components/outreach/contacts-panel";
import { ReviewIntelligenceCard } from "@/components/reviews/review-intelligence-card";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  fetchBusinessContacts,
  fetchBusinessDetail,
  fetchBusinessReviewIntelligence,
  fetchProfileNames,
  fetchOpportunityIdForBusiness,
  QueryError,
  type BusinessDetail,
} from "@/lib/data/queries";
import { industryName } from "@/lib/discovery/reference";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/validation/schemas";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Business" };

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[9rem_1fr] gap-3 py-1.5 text-sm">
      <dt className="text-foreground-light">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}

async function load(id: string): Promise<BusinessDetail | null> {
  try {
    return await fetchBusinessDetail(await createClient(), id);
  } catch (error) {
    // Not found, or another organisation's record: both are simply "not found" here.
    if (error instanceof QueryError && (error.code === "P0002" || error.code === "42501")) return null;
    throw error;
  }
}

export default async function BusinessPage(props: PageProps<"/businesses/[businessId]">) {
  const { businessId } = await props.params;
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "businesses.read")) return <AccessDenied permission="businesses.read" />;
  if (!isUuid(businessId)) notFound();
  const detail = await load(businessId);
  if (!detail) notFound();

  const b = detail.business;
  const canManage = can(org, "businesses.manage");
  const client = await createClient();
  const [reviews, opportunityId, contacts] = await Promise.all([
    can(org, "reviews.read") ? fetchBusinessReviewIntelligence(client, b.id) : null,
    can(org, "opportunities.read") ? fetchOpportunityIdForBusiness(client, b.id) : null,
    can(org, "contacts.read") ? fetchBusinessContacts(client, b.id) : null,
  ]);
  const contactNames = contacts
    ? Object.fromEntries(
        await fetchProfileNames(
          client,
          contacts.flatMap((c) => c.consents.flatMap((m) => [m.recorded_by, m.verified_by].filter((x): x is string => Boolean(x)))),
        ),
      )
    : {};
  const providerKeys = [
    ...new Set(detail.identifiers.filter((i) => i.kind === "provider_id").map((i) => i.namespace)),
  ].sort();

  return (
    <>
      <PageHeader
        title={b.display_name}
        description={[industryName(b.industry_key), [b.suburb, b.state, b.postcode].filter(Boolean).join(" ")]
          .filter(Boolean)
          .join(" · ")}
        actions={
          canManage && b.status === "active" ? (
            <BusinessRecordActions businessId={b.id} businessName={b.display_name} providerKeys={providerKeys} />
          ) : null
        }
      />
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <StatusBadge tone={toneForStatus(b.status)}>{humanise(b.status)}</StatusBadge>
        <SyntheticBadge synthetic={b.is_synthetic} />
        <span className="text-foreground-light">{humanise(b.structure)}</span>
        <Link href="/businesses" className="text-brand-link hover:underline">
          All businesses
        </Link>
      </div>

      {detail.merged_into ? (
        <Alert>
          <AlertTitle>Merged</AlertTitle>
          <AlertDescription>
            This record was merged into{" "}
            <Link href={`/businesses/${detail.merged_into.id}`} className="text-brand-link hover:underline">
              {detail.merged_into.display_name}
            </Link>
            . It is kept for history only.
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Record</CardTitle>
            <CardDescription>
              Contact details are business listing data, not consent to contact. Consent is recorded separately before
              any outreach.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <dl className="divide-y">
              <Row label="Street">{b.street ?? "—"}</Row>
              <Row label="Phone">
                <span className="font-mono">{b.phone_e164 ?? "—"}</span>
              </Row>
              <Row label="Website">{b.website_domain ?? "—"}</Row>
              <Row label="Categories">{b.categories.length ? b.categories.join(", ") : "—"}</Row>
              <Row label="ABN">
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
              </Row>
              {detail.parent ? (
                <Row label="Part of">
                  <Link href={`/businesses/${detail.parent.id}`} className="text-brand-link hover:underline">
                    {detail.parent.display_name}
                  </Link>
                </Row>
              ) : null}
              <Row label="Source">{humanise(b.source)}</Row>
              <Row label="First seen">
                <DateTime value={b.first_seen_at} />
              </Row>
              <Row label="Last seen">
                <DateTime value={b.last_seen_at} />
              </Row>
              <Row label="Last refreshed">
                <DateTime value={b.last_refreshed_at} />
              </Row>
            </dl>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Identifiers</CardTitle>
            <CardDescription>How this record is recognised across providers. Matching uses these first.</CardDescription>
          </CardHeader>
          <CardContent>
            {detail.identifiers.length === 0 ? (
              <p className="p-4 text-sm text-foreground-light">No identifiers.</p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Kind</TableHead>
                    <TableHead>Value</TableHead>
                    <TableHead>Linked by</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {detail.identifiers.map((i) => (
                    <TableRow key={`${i.kind}:${i.namespace}:${i.value}`}>
                      <TableCell>
                        {humanise(i.kind)}
                        {i.namespace ? <div className="text-xs text-foreground-lighter">{i.namespace}</div> : null}
                      </TableCell>
                      <TableCell className="max-w-64 truncate font-mono text-xs" title={i.value}>
                        {i.value}
                      </TableCell>
                      <TableCell className="text-xs">
                        {i.match_rule ? humanise(i.match_rule) : humanise(i.source)}
                        {i.match_confidence !== null && i.match_confidence < 1 ? (
                          <span className="text-foreground-light"> ({i.match_confidence.toFixed(2)})</span>
                        ) : null}
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>
      </div>

      {detail.candidates.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>Possible duplicates</CardTitle>
            <CardDescription>Pairs scored between the review and automatic-link thresholds wait for a person.</CardDescription>
          </CardHeader>
          <CardContent>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Other record</TableHead>
                  <TableHead>Why</TableHead>
                  {canManage ? <TableHead className="text-right">Decide</TableHead> : null}
                </TableRow>
              </TableHeader>
              <TableBody>
                {detail.candidates.map((c) => (
                  <TableRow key={c.id}>
                    <TableCell className="max-w-72 whitespace-normal">
                      <div className="flex items-center gap-2">
                        <Link href={`/businesses/${c.other.id}`} className="text-brand-link hover:underline">
                          {c.other.display_name}
                        </Link>
                        <SyntheticBadge synthetic={c.other.is_synthetic} />
                      </div>
                      <div className="text-xs text-foreground-light">
                        {[c.other.suburb, c.other.state, c.other.postcode].filter(Boolean).join(" ")}
                      </div>
                    </TableCell>
                    <TableCell>
                      <MatchSignals score={c.score} signals={c.signals} />
                    </TableCell>
                    {canManage ? (
                      <TableCell>
                        {c.status === "pending" ? (
                          <CandidateActions
                            candidateId={c.id}
                            keepName={c.keeps_other ? c.other.display_name : b.display_name}
                            mergeName={c.keeps_other ? b.display_name : c.other.display_name}
                          />
                        ) : null}
                      </TableCell>
                    ) : null}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
      ) : null}

      {contacts ? (
        <Card>
          <CardHeader>
            <CardTitle>Contacts and marketing eligibility</CardTitle>
            <CardDescription>
              Eligibility is checked again immediately before every commercial email. Missing or uncertain consent blocks sending.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <ContactsPanel
              businessId={b.id}
              contacts={contacts}
              canManage={can(org, "contacts.manage") && b.status === "active"}
              canVerify={can(org, "compliance.manage")}
              names={contactNames}
            />
          </CardContent>
        </Card>
      ) : null}

      {reviews ? (
        <ReviewIntelligenceCard
          businessId={b.id}
          data={reviews}
          opportunityId={opportunityId}
          canAnalyse={can(org, "reviews.analyse") && b.status === "active"}
          canVerify={can(org, "reviews.verify") && b.status === "active"}
        />
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Provider snapshots</CardTitle>
          <CardDescription>
            What each provider returned, kept only for the provider&apos;s permitted retention period and used only for
            its permitted purposes.
          </CardDescription>
        </CardHeader>
        <CardContent>
          {detail.snapshots.length === 0 ? (
            <p className="p-4 text-sm text-foreground-light">No snapshots inside their retention period.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Provider</TableHead>
                  <TableHead className="text-right">Rating</TableHead>
                  <TableHead>Completeness</TableHead>
                  <TableHead>Permitted uses</TableHead>
                  <TableHead>Fetched</TableHead>
                  <TableHead>Kept until</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {detail.snapshots.map((s) => (
                  <TableRow key={`${s.provider_key}:${s.capability}:${s.fetched_at}`}>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-xs">{s.provider_key}</span>
                        <SyntheticBadge synthetic={s.is_synthetic} />
                      </div>
                      <div className="text-xs text-foreground-lighter">{humanise(s.capability)}</div>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">
                      {s.rating === null ? "—" : `${s.rating.toFixed(1)} (${s.review_count ?? 0})`}
                    </TableCell>
                    <TableCell>{humanise(s.completeness)}</TableCell>
                    <TableCell className="max-w-56 text-xs whitespace-normal">
                      {s.permitted_uses.map(humanise).join(", ") || "None"}
                    </TableCell>
                    <TableCell>
                      <DateTime value={s.fetched_at} />
                    </TableCell>
                    <TableCell>
                      <DateTime value={s.retain_until} relative={false} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Locations</CardTitle>
          </CardHeader>
          <CardContent>
            {detail.locations.length === 0 ? (
              <p className="p-4 text-sm text-foreground-light">No locations recorded.</p>
            ) : (
              <ul className="divide-y text-sm">
                {detail.locations.map((l) => (
                  <li key={l.id} className="flex items-start justify-between gap-3 px-4 py-2">
                    <span>
                      {[l.street, l.suburb, l.state, l.postcode].filter(Boolean).join(", ") || "Address withheld"}
                      {l.provider_key ? <span className="text-xs text-foreground-lighter"> · {l.provider_key}</span> : null}
                    </span>
                    {l.is_primary ? <StatusBadge tone="neutral">Primary</StatusBadge> : null}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Merge history</CardTitle>
            <CardDescription>Append-only: merges cannot be edited or deleted.</CardDescription>
          </CardHeader>
          <CardContent>
            {detail.merge_history.length === 0 ? (
              <p className="p-4 text-sm text-foreground-light">No merges.</p>
            ) : (
              <ul className="divide-y text-sm">
                {detail.merge_history.map((m) => (
                  <li key={m.id} className="space-y-0.5 px-4 py-2">
                    <div>
                      {m.kept_business_id === b.id ? (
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
                      )}{" "}
                      <span className="text-foreground-light">
                        · {humanise(m.method)}
                        {m.score !== null ? ` (${m.score.toFixed(2)})` : ""} · <DateTime value={m.created_at} />
                      </span>
                    </div>
                    {m.reason ? <p className="text-xs text-foreground-light">{m.reason}</p> : null}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      </div>

      {detail.children.length > 0 ? (
        <Card>
          <CardHeader>
            <CardTitle>Branches and franchisees</CardTitle>
          </CardHeader>
          <CardContent>
            <ul className="divide-y text-sm">
              {detail.children.map((c) => (
                <li key={c.id} className="px-4 py-2">
                  <Link href={`/businesses/${c.id}`} className="text-brand-link hover:underline">
                    {c.display_name}
                  </Link>{" "}
                  <span className="text-foreground-light">{[c.suburb, c.state].filter(Boolean).join(" ")}</span>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : null}
    </>
  );
}
