import type { Metadata } from "next";
import Link from "next/link";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { NewTemplateDialog } from "@/components/outreach/template-actions";
import { Card, CardContent } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { fetchEmailTemplates } from "@/lib/data/queries";
import { TEMPLATE_CATEGORY_LABELS, type TemplateCategory } from "@/lib/email/variables";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Email Templates" };

export default async function EmailTemplatesPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "templates.read")) return <AccessDenied permission="templates.read" />;
  const templates = await fetchEmailTemplates(await createClient(), org.organisation_id);

  return (
    <>
      <PageHeader
        title="Email Templates"
        description="Owner-supplied wording, versioned. Drafts are reviewed and approved; approved versions never change, and only they can be sent."
        actions={can(org, "templates.manage") ? <NewTemplateDialog organisationId={org.organisation_id} /> : null}
      />
      <Card>
        <CardContent>
          {templates.length === 0 ? (
            <p className="p-4 text-sm text-foreground-light">No templates yet. Create one and paste your approved wording.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Template</TableHead>
                  <TableHead>Category</TableHead>
                  <TableHead>Versions</TableHead>
                  <TableHead>Updated</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {templates.map((t) => {
                  const latest = t.versions.toSorted((a, b) => b.version - a.version)[0];
                  const approved = t.versions.filter((v) => v.status === "approved").length;
                  return (
                    <TableRow key={t.id}>
                      <TableCell>
                        <Link href={`/email/templates/${t.id}`} className="font-medium text-brand-link hover:underline">
                          {t.name}
                        </Link>
                        <div className="text-xs text-foreground-lighter">{t.is_commercial ? "Commercial" : "Transactional"}</div>
                      </TableCell>
                      <TableCell>{TEMPLATE_CATEGORY_LABELS[t.category as TemplateCategory] ?? humanise(t.category)}</TableCell>
                      <TableCell>
                        {latest ? (
                          <StatusBadge tone={toneForStatus(latest.status)}>
                            v{latest.version} {humanise(latest.status)}
                          </StatusBadge>
                        ) : (
                          <span className="text-xs text-foreground-lighter">No versions</span>
                        )}
                        <div className="text-xs text-foreground-lighter">{approved} approved</div>
                      </TableCell>
                      <TableCell>
                        <DateTime value={t.updated_at} />
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </>
  );
}
