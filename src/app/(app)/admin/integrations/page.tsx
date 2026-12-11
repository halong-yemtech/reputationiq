import { PlusIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { SyntheticBadge } from "@/components/common/synthetic-badge";
import { AllowedHosts } from "@/components/providers/allowed-hosts";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fetchAllowedHosts, fetchProviderConfigs } from "@/lib/data/queries";
import { formatAudMicros } from "@/lib/money";
import { resolveExecutionMode } from "@/lib/safety/live-mode";
import { liveSideEffectsFlag } from "@/lib/env/server";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Integration Settings" };

const OWNER_RANK = 100;

export default async function IntegrationsPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "providers.manage")) return <AccessDenied permission="providers.manage" />;
  const supabase = await createClient();
  const [providers, hosts] = await Promise.all([
    fetchProviderConfigs(supabase, org.organisation_id),
    fetchAllowedHosts(supabase, org.organisation_id),
  ]);
  const execution = resolveExecutionMode(org.execution_mode, liveSideEffectsFlag());

  return (
    <>
      <PageHeader
        title="Integration Settings"
        description="Business data providers: connection, credentials, capabilities, licence-permitted uses, limits and costs."
        actions={
          <Button asChild>
            <Link href="/admin/integrations/new">
              <PlusIcon /> Add provider
            </Link>
          </Button>
        }
      />
      {execution.mode !== "live" ? (
        <Alert>
          <AlertTitle>Simulation mode</AlertTitle>
          <AlertDescription>
            {execution.reason} No provider is called over the network. Every provider, including HTTP providers, returns labelled synthetic
            data until live mode is approved for this organisation and enabled for the deployment. No live adapter is
            installed yet: one is added only once a real provider is chosen.
          </AlertDescription>
        </Alert>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Providers</CardTitle>
          <CardDescription>Lower priority numbers are preferred. Retired providers are kept for their history.</CardDescription>
        </CardHeader>
        <CardContent>
          {providers.length === 0 ? (
            <p className="p-4 text-sm text-foreground-light">No providers configured.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Provider</TableHead>
                  <TableHead>Type</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Priority</TableHead>
                  <TableHead className="text-right">Daily / monthly limit</TableHead>
                  <TableHead>Credential</TableHead>
                  <TableHead>Updated</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {providers.map((p) => (
                  <TableRow key={p.id}>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <Link href={`/admin/integrations/${p.id}`} className="font-medium text-brand-link hover:underline">
                          {p.name}
                        </Link>
                        <SyntheticBadge synthetic={p.is_synthetic || p.kind === "mock"} />
                      </div>
                      <div className="font-mono text-xs text-foreground-lighter">{p.key}</div>
                    </TableCell>
                    <TableCell>
                      {p.kind === "mock" ? "Simulated" : "HTTP"}
                      {p.base_url ? <div className="max-w-56 truncate text-xs text-foreground-lighter">{p.base_url}</div> : null}
                    </TableCell>
                    <TableCell>
                      <StatusBadge tone={toneForStatus(p.status)}>{humanise(p.status)}</StatusBadge>
                    </TableCell>
                    <TableCell className="text-right tabular-nums">{p.priority}</TableCell>
                    <TableCell className="text-right tabular-nums">
                      {formatAudMicros(p.daily_limit_micros)} / {formatAudMicros(p.monthly_limit_micros)}
                    </TableCell>
                    <TableCell className="text-sm">
                      {p.kind === "mock" || p.auth_type === "none" ? (
                        "Not needed"
                      ) : p.credential_set_at ? (
                        <>
                          Set <DateTime value={p.credential_set_at} />
                        </>
                      ) : (
                        <span className="text-warning">Missing</span>
                      )}
                    </TableCell>
                    <TableCell>
                      <DateTime value={p.updated_at} />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Approved destinations</CardTitle>
          <CardDescription>
            Providers may only call hosts on this list, and local, internal and reserved names are refused. A live
            adapter must also send its requests through the server&apos;s request guard, which refuses private, loopback
            and cloud metadata addresses and redirects to other hosts.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <AllowedHosts organisationId={org.organisation_id} hosts={hosts} canChange={org.role_rank >= OWNER_RANK} />
        </CardContent>
      </Card>
    </>
  );
}
