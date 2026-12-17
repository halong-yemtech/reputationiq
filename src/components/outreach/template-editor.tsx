"use client";

import { FileTextIcon, FileUpIcon, SaveIcon, Undo2Icon, XIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { DeliverabilityReportView } from "@/components/outreach/deliverability-report";
import { TemplateEmailPreview, type EmailPreviewSettings, type PreviewIdentityOption } from "@/components/outreach/email-preview";
import { assessTemplate } from "@/lib/email/deliverability";
import { htmlToPlainText, prepareUploadedHtml, templateTags } from "@/lib/email/html-import";
import { parseTemplate, templateVariables } from "@/lib/email/template";
import { SAMPLE_TEMPLATE, TEMPLATE_VARIABLES, TEMPLATE_VARIABLE_NAMES, type TemplateVariable } from "@/lib/email/variables";
import { saveTemplateVersion } from "@/server/actions/email";

/** Larger files are refused before reading; the stored HTML limit is 200,000 characters. */
const MAX_UPLOAD_BYTES = 1_000_000;

interface HtmlUpload {
  fileName: string;
  bytes: number;
  removed: string[];
  extracted: boolean;
  /** Template tags in the file that the import did not keep. */
  lostTags: string[];
  rewrittenWithTags: boolean;
  textCreated: boolean;
  subjectSet: boolean;
  /** What the upload replaced, for Undo. */
  previous: { subject: string; textBody: string; htmlBody: string };
}

function formatBytes(n: number): string {
  return n < 1024 ? `${n} bytes` : `${(n / 1024).toLocaleString("en-AU", { maximumFractionDigits: 1 })} KB`;
}

export interface TemplateDraft {
  versionId?: string;
  subject: string;
  textBody: string;
  htmlBody: string;
  requiredVariables: string[];
  lockedClaims: string[];
}

/** What the live preview needs besides the draft (see TemplateEmailPreview). */
export interface TemplateEditorPreview {
  isCommercial: boolean;
  identities: PreviewIdentityOption[];
  settings: EmailPreviewSettings;
  canUseBusinessData: boolean;
}

/** Edits a draft version, with a live preview of the email as sent. Nothing here sends email. */
export function TemplateEditor({
  templateId,
  initial,
  category,
  preview,
}: {
  templateId: string;
  initial: TemplateDraft;
  category?: string;
  preview: TemplateEditorPreview;
}) {
  const router = useRouter();
  const [subject, setSubject] = useState(initial.subject);
  const [textBody, setTextBody] = useState(initial.textBody);
  const [htmlBody, setHtmlBody] = useState(initial.htmlBody);
  const [required, setRequired] = useState<string[]>(initial.requiredVariables);
  const [claims, setClaims] = useState(initial.lockedClaims.join("\n"));
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const fileInput = useRef<HTMLInputElement>(null);
  const [upload, setUpload] = useState<HtmlUpload | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const analysis = useMemo(() => {
    try {
      const nodes = [...parseTemplate(subject), ...parseTemplate(textBody), ...(htmlBody ? parseTemplate(htmlBody) : [])];
      const vars = templateVariables(nodes);
      return { ok: true as const, used: [...vars.all].sort(), unconditional: vars.unconditional };
    } catch (e) {
      return { ok: false as const, error: e instanceof Error ? e.message : "Template error." };
    }
  }, [subject, textBody, htmlBody]);

  const previewContent = useMemo(
    () => ({
      subject,
      text_body: textBody,
      html_body: htmlBody || null,
      variables: required.filter((n) => analysis.ok && analysis.used.includes(n as TemplateVariable)).map((name) => ({ name, required: true })),
    }),
    [subject, textBody, htmlBody, required, analysis],
  );

  const deliverability = useMemo(
    () => assessTemplate({ subject, text_body: textBody, html_body: htmlBody || null, category }),
    [subject, textBody, htmlBody, category],
  );

  /** Reads an .html file into the HTML body. Nothing is saved until Save draft. */
  const importHtml = async (file: File | undefined) => {
    if (fileInput.current) fileInput.current.value = "";
    if (!file) return;
    setUploadError(null);
    if (!/\.html?$/i.test(file.name) && file.type !== "text/html") {
      setUploadError(`${file.name} is not an HTML file. Choose a .html or .htm file.`);
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      setUploadError(`${file.name} is ${formatBytes(file.size)}; files over ${formatBytes(MAX_UPLOAD_BYTES)} are not read.`);
      return;
    }
    let raw: string;
    try {
      raw = await file.text();
    } catch {
      setUploadError(`${file.name} could not be read.`);
      return;
    }
    const r = prepareUploadedHtml(raw);
    if (!r.ok) {
      setUploadError(`${file.name}: ${r.error}`);
      return;
    }
    const kept = new Set(templateTags(r.html));
    const lostTags = [...new Set(templateTags(raw))].filter((t) => !kept.has(t));
    const textCreated = !textBody.trim();
    const subjectSet = !subject.trim() && Boolean(r.title);
    setUpload({
      fileName: file.name,
      bytes: file.size,
      removed: r.removed.map((x) => `${x.count} ${x.label}`),
      extracted: r.extracted,
      lostTags,
      rewrittenWithTags: r.rewritten && kept.size > 0,
      textCreated,
      subjectSet,
      previous: { subject, textBody, htmlBody },
    });
    setHtmlBody(r.html);
    if (textCreated) setTextBody(htmlToPlainText(r.html));
    if (subjectSet && r.title) setSubject(r.title.slice(0, 300));
  };

  const undoUpload = () => {
    if (!upload) return;
    setSubject(upload.previous.subject);
    setTextBody(upload.previous.textBody);
    setHtmlBody(upload.previous.htmlBody);
    setUpload(null);
  };

  const textFromHtml = () => {
    const previous = textBody;
    setTextBody(htmlToPlainText(htmlBody));
    if (previous.trim()) {
      toast.success("Plain-text body replaced with text from the HTML.", {
        action: { label: "Undo", onClick: () => setTextBody(previous) },
      });
    }
  };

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
        <Field data-invalid={Boolean(uploadError)}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <FieldLabel htmlFor="t-html">HTML body (optional)</FieldLabel>
            <div className="flex flex-wrap gap-2">
              {htmlBody.trim() ? (
                <Button type="button" variant="outline" size="sm" onClick={textFromHtml}>
                  <FileTextIcon /> {textBody.trim() ? "Replace plain text from HTML" : "Create plain text from HTML"}
                </Button>
              ) : null}
              <Button type="button" variant="outline" size="sm" onClick={() => fileInput.current?.click()}>
                <FileUpIcon /> Upload HTML file
              </Button>
              <input
                ref={fileInput}
                type="file"
                accept=".html,.htm,text/html"
                className="sr-only"
                tabIndex={-1}
                aria-label="HTML file"
                onChange={(e) => void importHtml(e.target.files?.[0])}
              />
            </div>
          </div>
          <Textarea
            id="t-html"
            rows={8}
            className={`font-mono text-xs ${dragging ? "ring-2 ring-ring" : ""}`}
            value={htmlBody}
            placeholder="Paste HTML, upload a file, or drop an .html file here."
            onChange={(e) => setHtmlBody(e.target.value)}
            onDragOver={(e) => {
              if (!e.dataTransfer.types.includes("Files")) return;
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              setDragging(false);
              const file = e.dataTransfer.files?.[0];
              if (!file) return;
              e.preventDefault();
              void importHtml(file);
            }}
          />
          <FieldDescription>
            No scripts, frames, forms or event handlers: an uploaded file has them removed, and from a whole web page only the email
            part is kept. Values are HTML-escaped when sent, and the logo is added at the top. Left empty, non-commercial messages such
            as invoices are sent with the logo above an HTML copy of the text.
          </FieldDescription>
          <FieldError>{uploadError}</FieldError>
        </Field>
        {upload ? (
          <Alert>
            <FileUpIcon />
            <AlertTitle>
              Imported {upload.fileName} ({formatBytes(upload.bytes)})
            </AlertTitle>
            <AlertDescription>
              <ul className="list-disc space-y-0.5 pl-4">
                {upload.removed.length > 0 ? <li>Removed {upload.removed.join(", ")}.</li> : <li>Nothing needed removing.</li>}
                {upload.extracted ? <li>The file was a whole page; only the email part was kept. Check nothing is missing.</li> : null}
                {upload.lostTags.length > 0 ? (
                  <li className="text-warning">
                    Tags in the file that are not in the imported HTML: <span className="font-mono text-xs">{upload.lostTags.join(" ")}</span>
                  </li>
                ) : null}
                {upload.rewrittenWithTags ? <li>The HTML was rewritten while cleaning it; check the {"{{tags}}"} are where you expect.</li> : null}
                {upload.textCreated ? <li>The plain-text body was created from the HTML. Read it before saving: many inboxes show it.</li> : null}
                {upload.subjectSet ? <li>The subject was taken from the file&apos;s title.</li> : null}
                <li>Nothing is saved until you press Save draft.</li>
              </ul>
              <div className="mt-2 flex gap-2">
                <Button type="button" variant="outline" size="sm" onClick={undoUpload}>
                  <Undo2Icon /> Undo upload
                </Button>
                <Button type="button" variant="ghost" size="sm" onClick={() => setUpload(null)}>
                  <XIcon /> Dismiss
                </Button>
              </div>
            </AlertDescription>
          </Alert>
        ) : null}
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
        <Button onClick={save} disabled={pending || !analysis.ok} loading={pending}>
          <SaveIcon /> {pending ? "Saving…" : "Save draft"}
        </Button>
      </div>
      <div className="min-w-0 space-y-2">
        <h3 className="text-sm font-medium">Preview</h3>
        {analysis.ok ? (
          <TemplateEmailPreview
            content={previewContent}
            isCommercial={preview.isCommercial}
            identities={preview.identities}
            settings={preview.settings}
            canUseBusinessData={preview.canUseBusinessData}
          />
        ) : (
          <p className="text-sm text-destructive">{analysis.error}</p>
        )}
        <h3 className="pt-2 text-sm font-medium">Deliverability check</h3>
        <DeliverabilityReportView report={deliverability} />
      </div>
    </div>
  );
}
