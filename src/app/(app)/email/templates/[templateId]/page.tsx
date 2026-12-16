import { CodeIcon, EyeIcon, FileTextIcon, GitBranchIcon, LockIcon, MailCheckIcon, MailIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { BackLink, SectionCard } from "@/components/common/detail";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { DeliverabilityReportView } from "@/components/outreach/deliverability-report";
import { TemplateEmailPreview } from "@/components/outreach/email-preview";
import { TemplateVersionActions } from "@/components/outreach/template-actions";
import { TemplateEditor } from "@/components/outreach/template-editor";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { fetchEmailTemplate, fetchProfileNames, fetchSendingIdentities } from "@/lib/data/queries";
import { assessTemplate } from "@/lib/email/deliverability";
import { TEMPLATE_CATEGORY_LABELS, type TemplateCategory } from "@/lib/email/variables";
import { createClient } from "@/lib/supabase/server";
import { cn } from "@/lib/utils";
import { isUuid } from "@/lib/validation/schemas";
import { can, requireOrganisation } from "@/server/auth/session";
import { emailPreviewConfig } from "@/server/email/preview-config";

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
  // The preview composes the email as sent; real values need businesses and contacts.
  const preview = {
    isCommercial: template.is_commercial,
    identities: identities.map((i) => ({
      id: i.id,
      label: i.label,
      status: i.status,
      is_synthetic: i.is_synthetic,
      from_name: i.from_name,
      from_address: i.from_address,
      reply_domain: i.reply_domain,
      company_name: i.company_name,
      company_abn: i.company_abn,
      postal_address: i.postal_address,
    })),
    settings: emailPreviewConfig(),
    canUseBusinessData: can(org, "businesses.read") && can(org, "contacts.read"),
  };
  const category = TEMPLATE_CATEGORY_LABELS[template.category as TemplateCategory] ?? humanise(template.category);
  const editing = !selected || (selected.status === "draft" && canManage);

  return (
    <>
      <div className="space-y-3">
        <BackLink href="/email/templates">Email Templates</BackLink>
        <PageHeader
          title={template.name}
          description={`${category} · ${template.is_commercial ? "Commercial (consent, sender identification and unsubscribe required)" : "Transactional"}`}
          meta={
            <>
              <Badge variant="outline">{category}</Badge>
              <Badge variant="outline">{template.is_commercial ? "Commercial" : "Transactional"}</Badge>
              <Badge variant="outline">
                {versions.length} version{versions.length === 1 ? "" : "s"}
              </Badge>
            </>
          }
        />
      </div>
      <div className="grid gap-4 lg:grid-cols-[18rem_1fr] lg:gap-6">
        <SectionCard title="Versions" icon={GitBranchIcon} className="self-start" contentClassName="p-2">
          {versions.length === 0 ? (
            <p className="px-2 py-3 text-sm text-foreground-lighter">No versions yet.</p>
          ) : (
            <nav aria-label="Versions">
              <ul className="space-y-0.5">
                {versions.map((v) => {
                  const current = v.id === selected?.id;
                  return (
                    <li key={v.id}>
                      <Link
                        href={`/email/templates/${template.id}?version=${v.id}`}
                        aria-current={current ? "page" : undefined}
                        className={cn(
                          "flex items-center justify-between gap-2 rounded-lg px-3 py-2 transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
                          current ? "bg-surface-200" : "hover:bg-surface-100",
                        )}
                      >
                        <span className="min-w-0">
                          <span className={cn("block text-sm", current ? "font-medium text-foreground" : "text-foreground-light")}>
                            Version {v.version}
                          </span>
                          <span className="block text-xs text-foreground-lighter">
                            <DateTime value={v.created_at} />
                          </span>
                        </span>
                        <StatusBadge tone={toneForStatus(v.status)}>{humanise(v.status)}</StatusBadge>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </nav>
          )}
        </SectionCard>

        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <FileTextIcon className="size-4 text-foreground-lighter" aria-hidden />
              {selected ? `Version ${selected.version}` : "First version"}
              {selected ? <StatusBadge tone={toneForStatus(selected.status)}>{humanise(selected.status)}</StatusBadge> : null}
            </CardTitle>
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
          </CardHeader>
          {selected ? (
            <div className="border-b bg-surface-100 px-(--card-px) py-3">
              <TemplateVersionActions
                templateId={template.id}
                version={selected}
                canManage={canManage}
                canApprove={can(org, "templates.approve")}
                identities={identities.filter((i) => i.status === "approved").map((i) => ({ id: i.id, label: i.label }))}
              />
            </div>
          ) : null}
          <CardContent>
            {editing ? (
              <TemplateEditor
                key={selected?.id ?? "new"}
                templateId={template.id}
                category={template.category}
                preview={preview}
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
              <div className="space-y-6">
                <section className="space-y-3" aria-labelledby="preview-heading">
                  <h3 id="preview-heading" className="flex items-center gap-2 text-[13px] font-semibold text-foreground">
                    <EyeIcon className="size-3.5 text-foreground-lighter" aria-hidden />
                    Preview
                  </h3>
                  <TemplateEmailPreview
                    content={{ subject: selected.subject, text_body: selected.text_body, html_body: selected.html_body, variables: selected.variables }}
                    isCommercial={preview.isCommercial}
                    identities={preview.identities}
                    settings={preview.settings}
                    canUseBusinessData={preview.canUseBusinessData}
                  />
                </section>
                <div className="grid gap-6 xl:grid-cols-2">
                  <div className="space-y-3 text-sm">
                    <h3 className="flex items-center gap-2 text-[13px] font-semibold text-foreground">
                      <MailIcon className="size-3.5 text-foreground-lighter" aria-hidden />
                      Content
                    </h3>
                    <div className="rounded-lg border">
                      <div className="border-b bg-surface-100 px-3 py-2 text-xs">
                        <span className="text-foreground-lighter">Subject </span>
                        <span className="font-medium text-foreground">{selected.subject}</span>
                      </div>
                      <pre className="whitespace-pre-wrap p-3 font-mono text-xs text-foreground-light">{selected.text_body}</pre>
                    </div>
                    {selected.html_body ? (
                      <details className="group rounded-lg border">
                        <summary className="flex cursor-pointer items-center gap-2 px-3 py-2 text-xs text-foreground-light hover:text-foreground">
                          <CodeIcon className="size-3.5" aria-hidden />
                          HTML source
                        </summary>
                        <pre className="max-h-80 overflow-auto border-t bg-surface-100 p-3 font-mono text-xs">{selected.html_body}</pre>
                      </details>
                    ) : null}
                    {selected.locked_claims.length > 0 ? (
                      <div className="rounded-lg border bg-surface-100 p-3">
                        <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                          <LockIcon className="size-3" aria-hidden />
                          Locked claims
                        </div>
                        <ul className="mt-1 list-disc pl-5 text-xs text-foreground-light">
                          {selected.locked_claims.map((c) => (
                            <li key={c}>{c}</li>
                          ))}
                        </ul>
                      </div>
                    ) : null}
                  </div>
                  <div className="space-y-3 text-sm">
                    <h3 className="flex items-center gap-2 text-[13px] font-semibold text-foreground">
                      <MailCheckIcon className="size-3.5 text-foreground-lighter" aria-hidden />
                      Deliverability check
                    </h3>
                    <DeliverabilityReportView
                      report={assessTemplate({
                        subject: selected.subject,
                        text_body: selected.text_body,
                        html_body: selected.html_body,
                        category: template.category,
                      })}
                    />
                  </div>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </>
  );
}
