import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fetchClients } from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Clients" };

export default async function ClientsPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "agreements.read")) return <AccessDenied permission="agreements.read" />;
  const rows = await fetchClients(await createClient(), org.organisation_id);

  return (
    <>
      <PageHeader
        title="Clients"
        description="Businesses with an accepted agreement and verified authority to act. Review cases (Phase 6) and invoices (Phase 7) attach here."
      />
      <Card>
        <CardContent>
          {rows.length === 0 ? (
            <p className="p-4 text-sm text-foreground-light">No clients yet.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Business</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>First agreement</TableHead>
                  <TableHead>Client since</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((c) => (
                  <TableRow key={c.id}>
                    <TableCell>
                      <Link href={`/businesses/${c.business_id}`} className="text-brand-link hover:underline">
                        {c.business_name}
                      </Link>{" "}
                      <SyntheticBadge synthetic={c.is_synthetic} />
                    </TableCell>
                    <TableCell>
                      <StatusBadge tone={toneForStatus(c.status)}>{humanise(c.status)}</StatusBadge>
                    </TableCell>
                    <TableCell>
                      {c.first_agreement_id ? (
                        <Link href={`/agreements/${c.first_agreement_id}`} className="text-brand-link hover:underline">
                          View
                        </Link>
                      ) : (
                        "—"
                      )}
                    </TableCell>
                    <TableCell className="text-xs">
                      <DateTime value={c.created_at} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </>
  );
}
