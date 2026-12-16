"use client";

import { SaveIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { DeliverabilityReportView } from "@/components/outreach/deliverability-report";
import { assessTemplate } from "@/lib/email/deliverability";
import { parseTemplate, renderTemplate, templateVariables } from "@/lib/email/template";
import { SAMPLE_TEMPLATE, SAMPLE_VARIABLES, TEMPLATE_VARIABLES, TEMPLATE_VARIABLE_NAMES, type TemplateVariable } from "@/lib/email/variables";
import { saveTemplateVersion } from "@/server/actions/email";

export interface TemplateDraft {
  versionId?: string;
  subject: string;
  textBody: string;
  htmlBody: string;
  requiredVariables: string[];
  lockedClaims: string[];
}

/** Edits a draft version. Preview uses labelled sample values; nothing here sends email. */
export function TemplateEditor({ templateId, initial, category }: { templateId: string; initial: TemplateDraft; category?: string }) {
  const router = useRouter();
  const [subject, setSubject] = useState(initial.subject);
  const [textBody, setTextBody] = useState(initial.textBody);
  const [htmlBody, setHtmlBody] = useState(initial.htmlBody);
  const [required, setRequired] = useState<string[]>(initial.requiredVariables);
  const [claims, setClaims] = useState(initial.lockedClaims.join("\n"));
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const analysis = useMemo(() => {
    try {
      const nodes = [...parseTemplate(subject), ...parseTemplate(textBody), ...(htmlBody ? parseTemplate(htmlBody) : [])];
      const vars = templateVariables(nodes);
      const preview = renderTemplate(
        { subject, text_body: textBody, html_body: htmlBody || null, variables: [] },
        SAMPLE_VARIABLES,
      );
      return { ok: true as const, used: [...vars.all].sort(), unconditional: vars.unconditional, preview };
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : "Template error." };
    }
  }, [subject, textBody, htmlBody]);

  const deliverability = useMemo(
    () => assessTemplate({ subject, text_body: textBody, html_body: htmlBody || null, category }),
    [subject, textBody, htmlBody, category],
  );

  const insert = (name: TemplateVariable) => setTextBody((t) => `${t}{{${name}}}`);

  const save = () =>
    start(async () => {
      setError(null);
      const r = await saveTemplateVersion({
        templateId,
        versionId: initial.versionId,
        subject,
        textBody,
        htmlBody: htmlBody || undefined,
        requiredVariables: required.filter((n) => analysis.ok && analysis.used.includes(n as TemplateVariable)),
        lockedClaims: claims.split("\n").map((l) => l.trim()).filter(Boolean),
      });
      if (r.ok) {
        toast.success("Draft saved.");
        router.replace(`/email/templates/${templateId}?version=${r.data}`);
      } else setError(r.fieldErrors?.textBody?.[0] ?? r.error);
    });

  return (
    <div className="grid gap-6 xl:grid-cols-2">
      <div className="space-y-4">
        {!textBody && !subject ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              setSubject(SAMPLE_TEMPLATE.subject);
              setTextBody(SAMPLE_TEMPLATE.text);
            }}
          >
            Start from the sample structure
          </Button>
        ) : null}
        <Field>
          <FieldLabel htmlFor="t-subject">Subject</FieldLabel>
          <Input id="t-subject" maxLength={300} value={subject} onChange={(e) => setSubject(e.target.value)} />
        </Field>
        <Field data-invalid={Boolean(error)}>
          <FieldLabel htmlFor="t-text">Plain-text body</FieldLabel>
          <Textarea id="t-text" rows={14} className="font-mono text-xs" value={textBody} onChange={(e) => setTextBody(e.target.value)} />
          <FieldDescription>
            Use {"{{variable}}"} and {"{{#if variable}}…{{else}}…{{/if}}"}. The sender identification and unsubscribe footer are added
            automatically to commercial email.
          </FieldDescription>
          <FieldError>{error ?? (analysis.ok ? null : analysis.error)}</FieldError>
        </Field>
        <div className="flex flex-wrap gap-1">
          {TEMPLATE_VARIABLE_NAMES.filter((n) => TEMPLATE_VARIABLES[n].availableFrom <= 4).map((n) => (
            <Button key={n} type="button" variant="outline" size="sm" className="font-mono text-xs" onClick={() => insert(n)}>
              {`{{${n}}}`}
            </Button>
          ))}
        </div>
        <Field>
          <FieldLabel htmlFor="t-html">HTML body (optional)</FieldLabel>
          <Textarea id="t-html" rows={8} className="font-mono text-xs" value={htmlBody} onChange={(e) => setHtmlBody(e.target.value)} />
          <FieldDescription>No scripts, frames, forms or event handlers. Values are HTML-escaped when sent, and the logo is added at the top. Left empty, non-commercial messages such as invoices are sent with the logo above an HTML copy of the text.</FieldDescription>
        </Field>
        {analysis.ok && analysis.used.length > 0 ? (
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium">Required variables</legend>
            <p className="text-xs text-foreground-light">
              A message whose required variable is empty is blocked, not sent. Variables used outside {"{{#if}}"} are always required.
            </p>
            {analysis.used.map((n) => (
              <Field key={n} orientation="horizontal">
                <Checkbox
                  id={`req-${n}`}
                  checked={required.includes(n) || analysis.unconditional.has(n)}
                  disabled={analysis.unconditional.has(n)}
                  onCheckedChange={(c) => setRequired((r) => (c === true ? [...new Set([...r, n])] : r.filter((x) => x !== n)))}
                />
                <FieldLabel htmlFor={`req-${n}`} className="font-normal">
                  <span className="font-mono text-xs">{n}</span>
                  <span className="text-xs text-foreground-lighter">
                    {" "}
                    {TEMPLATE_VARIABLES[n].source}
                    {TEMPLATE_VARIABLES[n].availableFrom > 4 ? ` (available from Phase ${TEMPLATE_VARIABLES[n].availableFrom})` : ""}
                  </span>
                </FieldLabel>
              </Field>
            ))}
          </fieldset>
        ) : null}
        <Field>
          <FieldLabel htmlFor="t-claims">Locked claims (one per line, optional)</FieldLabel>
          <Textarea id="t-claims" rows={3} value={claims} onChange={(e) => setClaims(e.target.value)} />
          <FieldDescription>Approved commercial statements that AI replies may never reword (Phase 5).</FieldDescription>
        </Field>
        <Button onClick={save} disabled={pending || !analysis.ok}>
          <SaveIcon /> {pending ? "Saving…" : "Save draft"}
        </Button>
      </div>
      <div className="space-y-2">
        <h3 className="text-sm font-medium">Preview with sample values</h3>
        {analysis.ok && analysis.preview.ok ? (
          <div className="space-y-2 rounded-md border bg-surface-100 p-4 text-sm">
            <div className="font-medium">{analysis.preview.subject}</div>
            <pre className="whitespace-pre-wrap font-sans">{analysis.preview.text}</pre>
          </div>
        ) : (
          <p className="text-sm text-destructive">{analysis.ok && !analysis.preview.ok ? analysis.preview.error : null}</p>
        )}
        <p className="text-xs text-foreground-lighter">Labelled preview. Real values come from the business record and sending identity at send time.</p>
        <h3 className="pt-2 text-sm font-medium">Deliverability check</h3>
        <DeliverabilityReportView report={deliverability} />
      </div>
    </div>
  );
}
