import type { Metadata } from "next";
import { CheckIcon, MinusIcon } from "lucide-react";
import { AccessDenied } from "@/components/common/access-denied";
import { PageHeader } from "@/components/common/page-header";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fetchRolePermissionMatrix } from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Permissions" };

export default async function PermissionsPage() {
  const session = await requireOrganisation();
  if (!can(session.active, "members.read")) return <AccessDenied permission="members.read" />;
  const matrix = await fetchRolePermissionMatrix(await createClient());
  const granted = new Set(matrix.grants.map((g) => `${g.role_key}:${g.permission_key}`));

  return (
    <>
      <PageHeader
        title="Permissions"
        description="What each role can do, read from the database that enforces it. Roles are defined in migrations, so changes are reviewed like code."
      />
      <Card>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Permission</TableHead>
                {matrix.roles.map((r) => (
                  <TableHead key={r.key} className="text-center" title={r.description}>
                    {r.name}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {matrix.permissions.map((p) => (
                <TableRow key={p.key}>
                  <TableCell>
                    <div className="font-mono text-xs">
                      {p.key}
                      {p.is_sensitive ? <span className="ml-1 text-warning">(sensitive)</span> : null}
                    </div>
                    <div className="text-xs text-muted-foreground">{p.description}</div>
                  </TableCell>
                  {matrix.roles.map((r) => (
                    <TableCell key={r.key} className="text-center">
                      {granted.has(`${r.key}:${p.key}`) ? (
                        <CheckIcon className="mx-auto size-4 text-brand-link" aria-label="Granted" />
                      ) : (
                        <MinusIcon className="mx-auto size-4 text-muted-foreground/50" aria-label="Not granted" />
                      )}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </>
  );
}
