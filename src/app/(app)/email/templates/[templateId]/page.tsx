import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { TemplateEditor } from "@/components/outreach/template-editor";
import { TemplateVersionActions } from "@/components/outreach/template-actions";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableRow } from "@/components/ui/table";
import { fetchEmailTemplate, fetchProfileNames, fetchSendingIdentities } from "@/lib/data/queries";
import { renderTemplate } from "@/lib/email/template";
import { SAMPLE_VARIABLES, TEMPLATE_CATEGORY_LABELS, type TemplateCategory } from "@/lib/email/variables";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/validation/schemas";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "Email Template" };

export default async function EmailTemplatePage(props: PageProps<"/email/templates/[templateId]">) {
  const { templateId } = await props.params;
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "templates.read")) return <AccessDenied permission="templates.read" />;
  if (!isUuid(templateId)) notFound();
  const client = await createClient();
  const data = await fetchEmailTemplate(client, org.organisation_id, templateId);
  if (!data) notFound();
  const { template, versions } = data;
  const search = await props.searchParams;
  const requested = typeof search.version === "string" ? search.version : undefined;
  const selected = versions.find((v) => v.id === requested) ?? versions[0];
  const canManage = can(org, "templates.manage");
  const [identities, names] = await Promise.all([
    can(org, "campaigns.read") ? fetchSendingIdentities(client, org.organisation_id) : Promise.resolve([]),
    fetchProfileNames(client, versions.flatMap((v) => [v.created_by, v.approved_by].filter((x): x is string => Boolean(x)))),
  ]);
  const preview = selected
    ? renderTemplate({ ...selected, variables: [] }, SAMPLE_VARIABLES)
    : null;

  return (
    <>
      <PageHeader
        title={template.name}
        description={`${TEMPLATE_CATEGORY_LABELS[template.category as TemplateCategory] ?? humanise(template.category)} · ${template.is_commercial ? "Commercial (consent, sender identification and unsubscribe required)" : "Transactional"}`}
      />
      <Link href="/email/templates" className="text-sm text-brand-link hover:underline">
        All templates
      </Link>
      <div className="grid gap-6 lg:grid-cols-[18rem_1fr]">
        <Card>
          <CardHeader>
            <CardTitle>Versions</CardTitle>
          </CardHeader>
          <CardContent>
            <Table>
              <TableBody>
                {versions.map((v) => (
                  <TableRow key={v.id} data-state={v.id === selected?.id ? "selected" : undefined}>
                    <TableCell>
                      <Link href={`/email/templates/${template.id}?version=${v.id}`} className="text-brand-link hover:underline">
                        Version {v.version}
                      </Link>
                      <div className="text-xs text-foreground-lighter">
                        <DateTime value={v.created_at} />
                      </div>
                    </TableCell>
                    <TableCell className="text-right">
                      <StatusBadge tone={toneForStatus(v.status)}>{humanise(v.status)}</StatusBadge>
                    </TableCell>
                  </TableRow>
                ))}
                {versions.length === 0 ? (
                  <TableRow>
                    <TableCell className="text-sm text-foreground-light">No versions yet.</TableCell>
                  </TableRow>
                ) : null}
              </TableBody>
            </Table>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="flex flex-row flex-wrap items-start justify-between gap-3">
            <div className="space-y-1.5">
              <CardTitle>{selected ? `Version ${selected.version}` : "First version"}</CardTitle>
              <CardDescription>
                {selected?.approved_at ? (
                  <>
                    Approved <DateTime value={selected.approved_at} />
                    {selected.approved_by ? ` by ${names.get(selected.approved_by) ?? "a member"}` : ""}. Content hash{" "}
                    <span className="font-mono">{selected.content_sha256.slice(0, 12)}</span>.
                  </>
                ) : selected?.review_note ? (
                  `Reviewer note: ${selected.review_note}`
                ) : (
                  "Drafts can be edited. Submit for review when ready."
                )}
              </CardDescription>
            </div>
            {selected ? (
              <TemplateVersionActions
                templateId={template.id}
                version={selected}
                canManage={canManage}
                canApprove={can(org, "templates.approve")}
                identities={identities.filter((i) => i.status === "approved").map((i) => ({ id: i.id, label: i.label }))}
              />
            ) : null}
          </CardHeader>
          <CardContent>
            {!selected || (selected.status === "draft" && canManage) ? (
              <TemplateEditor
                key={selected?.id ?? "new"}
                templateId={template.id}
                initial={{
                  versionId: selected?.id,
                  subject: selected?.subject ?? "",
                  textBody: selected?.text_body ?? "",
                  htmlBody: selected?.html_body ?? "",
                  requiredVariables: selected?.variables.filter((v) => v.required).map((v) => v.name) ?? [],
                  lockedClaims: selected?.locked_claims ?? [],
                }}
              />
            ) : (
              <div className="grid gap-6 xl:grid-cols-2">
                <div className="space-y-2 text-sm">
                  <div className="font-medium">{selected.subject}</div>
                  <pre className="whitespace-pre-wrap rounded-md border bg-surface-100 p-3 font-mono text-xs">{selected.text_body}</pre>
                  {selected.html_body ? (
                    <details>
                      <summary className="cursor-pointer text-xs text-foreground-light">HTML source</summary>
                      <pre className="mt-2 max-h-80 overflow-auto rounded-md border bg-surface-100 p-3 font-mono text-xs">{selected.html_body}</pre>
                    </details>
                  ) : null}
                  {selected.locked_claims.length > 0 ? (
                    <div>
                      <div className="text-xs font-medium">Locked claims</div>
                      <ul className="list-disc pl-5 text-xs text-foreground-light">
                        {selected.locked_claims.map((c) => (
                          <li key={c}>{c}</li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </div>
                <div className="space-y-2 text-sm">
                  <h3 className="font-medium">Preview with sample values</h3>
                  {preview?.ok ? (
                    <div className="rounded-md border bg-surface-100 p-3">
                      <div className="font-medium">{preview.subject}</div>
                      <pre className="whitespace-pre-wrap font-sans">{preview.text}</pre>
                    </div>
                  ) : (
                    <p className="text-destructive">{preview && !preview.ok ? preview.error : null}</p>
                  )}
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </>
  );
}
