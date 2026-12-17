"use client";

import {
  Building2Icon,
  ChevronsUpDownIcon,
  CircleAlertIcon,
  EyeIcon,
  InfoIcon,
  Maximize2Icon,
  MonitorIcon,
  SearchIcon,
  SmartphoneIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useMemo, useRef, useState, useTransition, type ReactNode } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { EmailMessagePreview, EmailPreviewContext, PreviewBusinessOption } from "@/lib/data/queries";
import {
  PLACEHOLDER_IDENTITY,
  SAMPLE_RECIPIENT,
  buildEmailPreview,
  sampleValues,
  type EmailPreview,
  type PreviewIdentity,
} from "@/lib/email/preview";
import type { TemplateContent } from "@/lib/email/template";
import { isTemplateVariable, type TemplateVariable } from "@/lib/email/variables";
import { cn } from "@/lib/utils";
import { loadEmailMessagePreview, loadEmailPreviewContext, searchPreviewBusinesses } from "@/server/actions/email-preview";

/* -------------------------------------------------------------------------- */
/* Shared types                                                               */
/* -------------------------------------------------------------------------- */

/** What the deployment contributes to a message (see src/server/email/preview-config.ts). */
export interface EmailPreviewSettings {
  logoUrl: string | null;
  appBaseUrl: string | null;
  unsubscribeConfigured: boolean;
}

export interface PreviewIdentityOption extends PreviewIdentity {
  id: string;
  label: string;
  status: string;
  is_synthetic: boolean;
}

export interface PreviewNotice {
  tone: "info" | "warning" | "error";
  title: string;
  body?: ReactNode;
}

type Device = "desktop" | "mobile";
type View = "email" | "text" | "headers";

/* -------------------------------------------------------------------------- */
/* The frame: envelope, views, device widths                                  */
/* -------------------------------------------------------------------------- */

function Notices({ notices }: { notices: PreviewNotice[] }) {
  if (notices.length === 0) return null;
  return (
    <div className="space-y-2">
      {notices.map((n) => {
        const Icon = n.tone === "error" ? CircleAlertIcon : n.tone === "warning" ? TriangleAlertIcon : InfoIcon;
        return (
          <Alert key={n.title} variant={n.tone === "error" ? "destructive" : "default"}>
            <Icon className={cn(n.tone === "warning" && "text-warning", n.tone === "info" && "text-foreground-lighter")} aria-hidden />
            <AlertTitle>{n.title}</AlertTitle>
            {n.body ? <AlertDescription>{n.body}</AlertDescription> : null}
          </Alert>
        );
      })}
    </div>
  );
}

function EnvelopeRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[4.5rem_1fr] gap-2 text-xs">
      <dt className="text-foreground-lighter">{label}</dt>
      <dd className="min-w-0 truncate text-foreground-light" title={typeof children === "string" ? children : undefined}>
        {children}
      </dd>
    </div>
  );
}

function PreviewBody({ preview, view, device, height }: { preview: Extract<EmailPreview, { ok: true }>; view: View; device: Device; height: string }) {
  if (view === "headers") {
    return (
      <div className="mx-auto max-w-180 overflow-hidden rounded-md border bg-card">
        <table className="w-full text-left text-xs">
          <tbody>
            {Object.entries(preview.headers).map(([k, v]) => (
              <tr key={k} className="border-b last:border-b-0">
                <th scope="row" className="w-44 whitespace-nowrap bg-surface-100 px-3 py-2 align-top font-mono font-medium text-foreground">
                  {k}
                </th>
                <td className="px-3 py-2 font-mono break-all text-foreground-light">{v}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="border-t bg-surface-100 px-3 py-2 text-xs text-foreground-lighter">
          The unsubscribe and reply addresses are placeholders: real ones carry a signed, per-recipient token made at send time.
        </p>
      </div>
    );
  }
  if (view === "text" || !preview.document) {
    return (
      <pre
        className="mx-auto max-w-180 overflow-auto rounded-md border bg-card p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap text-foreground"
        style={{ maxHeight: height }}
      >
        {preview.text}
      </pre>
    );
  }
  return (
    <div
      className={cn(
        "mx-auto overflow-hidden bg-white transition-[width] duration-200",
        device === "mobile" ? "w-97.5 max-w-full rounded-[1.75rem] border-8 border-border-strong" : "w-full max-w-180 rounded-md border",
      )}
    >
      <iframe
        title="Email preview"
        // No scripts and no navigation of the frame; links open in a new tab.
        sandbox="allow-popups allow-popups-to-escape-sandbox"
        srcDoc={preview.document}
        className="block w-full border-0 bg-white"
        style={{ height }}
      />
    </div>
  );
}

/**
 * Shows one composed email: who it is from and to, then the HTML as a mail
 * client would show it (desktop or phone width), the plain-text part, or the
 * headers. The frame runs no scripts.
 */
export function EmailPreviewFrame({
  preview,
  notices = [],
  toolbar,
  loading = false,
  expandable = true,
  height = "36rem",
}: {
  preview: EmailPreview;
  notices?: PreviewNotice[];
  toolbar?: ReactNode;
  loading?: boolean;
  expandable?: boolean;
  height?: string;
}) {
  const [view, setView] = useState<View>("email");
  const [device, setDevice] = useState<Device>("desktop");
  const [expanded, setExpanded] = useState(false);
  const shownView: View = preview.ok && !preview.document && view === "email" ? "text" : view;

  const controls = preview.ok ? (
    <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-surface-100 px-3 py-2">
      <Tabs value={shownView} onValueChange={(v) => setView(v as View)}>
        <TabsList>
          {preview.document ? <TabsTrigger value="email">Email</TabsTrigger> : null}
          <TabsTrigger value="text">Plain text</TabsTrigger>
          <TabsTrigger value="headers">Headers</TabsTrigger>
        </TabsList>
      </Tabs>
      <div className="flex items-center gap-1">
        {shownView === "email" ? (
          <div className="flex items-center rounded-md border bg-card p-0.5" role="group" aria-label="Screen width">
            <Button
              type="button"
              size="icon-sm"
              variant={device === "desktop" ? "secondary" : "ghost"}
              aria-pressed={device === "desktop"}
              aria-label="Desktop width"
              title="Desktop width"
              onClick={() => setDevice("desktop")}
            >
              <MonitorIcon />
            </Button>
            <Button
              type="button"
              size="icon-sm"
              variant={device === "mobile" ? "secondary" : "ghost"}
              aria-pressed={device === "mobile"}
              aria-label="Phone width"
              title="Phone width"
              onClick={() => setDevice("mobile")}
            >
              <SmartphoneIcon />
            </Button>
          </div>
        ) : null}
        {expandable ? (
          <Button type="button" size="icon-sm" variant="ghost" aria-label="Open a larger preview" title="Open a larger preview" onClick={() => setExpanded(true)}>
            <Maximize2Icon />
          </Button>
        ) : null}
      </div>
    </div>
  ) : null;

  return (
    <div className="space-y-3">
      {toolbar}
      <Notices notices={notices} />
      <div className="relative overflow-hidden rounded-lg border bg-card" aria-busy={loading}>
        {preview.ok ? (
          <>
            <div className="space-y-2 border-b px-4 py-3">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <p className="min-w-0 text-[15px] leading-snug font-semibold text-heading">{preview.subject}</p>
                {preview.missing.length > 0 ? (
                  <Badge variant="destructive">Would be blocked</Badge>
                ) : (
                  <Badge variant="outline" className="text-success">
                    Ready to render
                  </Badge>
                )}
              </div>
              <dl className="space-y-0.5">
                <EnvelopeRow label="From">{preview.from}</EnvelopeRow>
                <EnvelopeRow label="To">{preview.to}</EnvelopeRow>
                {preview.replyTo ? <EnvelopeRow label="Reply-To">{preview.replyTo}</EnvelopeRow> : null}
              </dl>
            </div>
            {controls}
            <div className="bg-surface-200 p-3 sm:p-4">
              <PreviewBody preview={preview} view={shownView} device={device} height={height} />
            </div>
          </>
        ) : (
          <div className="px-4 py-6 text-sm text-destructive">{preview.error}</div>
        )}
        {loading ? (
          <div className="absolute inset-0 flex items-center justify-center bg-card/60">
            <Spinner />
          </div>
        ) : null}
      </div>
      {expandable && preview.ok ? (
        <Dialog open={expanded} onOpenChange={setExpanded}>
          <DialogContent className="sm:max-w-5xl">
            <DialogHeader>
              <DialogTitle>Email preview</DialogTitle>
              <DialogDescription className="truncate">{preview.subject}</DialogDescription>
            </DialogHeader>
            <EmailPreviewFrame preview={preview} expandable={false} height="70vh" />
          </DialogContent>
        </Dialog>
      ) : null}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/* Template preview: sample values or a business's real values                */
/* -------------------------------------------------------------------------- */

function toValues(variables: Record<string, string | null>): Partial<Record<TemplateVariable, string | null>> {
  const out: Partial<Record<TemplateVariable, string | null>> = {};
  for (const [k, v] of Object.entries(variables)) if (isTemplateVariable(k)) out[k] = v;
  return out;
}

function defaultIdentity(identities: PreviewIdentityOption[]): PreviewIdentityOption | null {
  return identities.find((i) => i.status === "approved") ?? identities.find((i) => i.status !== "retired") ?? null;
}

function BusinessPicker({ value, onChange, disabled }: { value: PreviewBusinessOption | null; onChange: (b: PreviewBusinessOption) => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<PreviewBusinessOption[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const search = (text: string) =>
    start(async () => {
      const r = await searchPreviewBusinesses(text);
      if (r.ok) {
        setResults(r.data);
        setError(null);
      } else setError(r.error);
    });

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next && results === null) search("");
      }}
    >
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" size="sm" className="max-w-72 justify-between gap-2" disabled={disabled}>
          <Building2Icon className="text-foreground-lighter" />
          <span className="truncate">{value ? value.display_name : "Choose a business"}</span>
          <ChevronsUpDownIcon className="text-foreground-lighter" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 p-2">
        <div className="relative">
          <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-foreground-lighter" aria-hidden />
          <Input
            autoFocus
            value={query}
            placeholder="Search businesses"
            aria-label="Search businesses"
            className="pl-8"
            onChange={(e) => {
              const text = e.target.value;
              setQuery(text);
              if (timer.current) clearTimeout(timer.current);
              timer.current = setTimeout(() => search(text), 250);
            }}
          />
        </div>
        <div className="mt-2 max-h-72 overflow-y-auto" role="listbox" aria-label="Businesses" aria-busy={pending}>
          {error ? <p className="px-2 py-3 text-xs text-destructive">{error}</p> : null}
          {results === null || (pending && results.length === 0) ? (
            <div className="flex justify-center py-4">
              <Spinner />
            </div>
          ) : results.length === 0 ? (
            <p className="px-2 py-3 text-xs text-foreground-lighter">No businesses match.</p>
          ) : (
            results.map((b) => (
              <button
                key={b.id}
                type="button"
                role="option"
                aria-selected={value?.id === b.id}
                className={cn(
                  "flex w-full flex-col items-start rounded-md px-2 py-1.5 text-left outline-none hover:bg-surface-100 focus-visible:bg-surface-100",
                  value?.id === b.id && "bg-surface-200",
                )}
                onClick={() => {
                  onChange(b);
                  setOpen(false);
                }}
              >
                <span className="w-full truncate text-sm text-foreground">{b.display_name}</span>
                <span className="text-xs text-foreground-lighter">
                  {[b.suburb, b.state].filter(Boolean).join(" ") || "No location"}
                  {b.is_synthetic ? " · test data" : ""}
                </span>
              </button>
            ))
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function settingsNotices(settings: EmailPreviewSettings, isCommercial: boolean): PreviewNotice[] {
  const out: PreviewNotice[] = [];
  if (isCommercial && !settings.unsubscribeConfigured) {
    out.push({
      tone: "warning",
      title: "Unsubscribe links are not set up",
      body: "Commercial email is blocked until UNSUBSCRIBE_TOKEN_SECRET and APP_BASE_URL are set. The link shown is a placeholder.",
    });
  }
  if (!settings.logoUrl) out.push({ tone: "info", title: "No logo", body: "Set APP_BASE_URL so the logo appears at the top of HTML email." });
  return out;
}

function missingNotice(preview: EmailPreview): PreviewNotice[] {
  if (!preview.ok || preview.missing.length === 0) return [];
  return [
    {
      tone: "error",
      title: "This email would be blocked",
      body: (
        <>
          No value for {preview.missing.map((m) => m.label.toLowerCase()).join(", ")}. A message with an empty required value is held
          for a person, never sent. Sources: {[...new Set(preview.missing.map((m) => m.source.toLowerCase()))].join("; ")}.
        </>
      ),
    },
  ];
}

/**
 * Previews a template version (saved or being edited) as the recipient would
 * see it, with sample values or a chosen business's real values, through the
 * chosen sending identity. Nothing is sent.
 */
export function TemplateEmailPreview({
  content,
  isCommercial,
  identities,
  settings,
  canUseBusinessData,
}: {
  content: TemplateContent;
  isCommercial: boolean;
  identities: PreviewIdentityOption[];
  settings: EmailPreviewSettings;
  canUseBusinessData: boolean;
}) {
  const [source, setSource] = useState<"sample" | "business">("sample");
  const [business, setBusiness] = useState<PreviewBusinessOption | null>(null);
  const [identityId, setIdentityId] = useState<string>("auto");
  const [context, setContext] = useState<EmailPreviewContext | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const load = (businessId: string, chosenIdentity: string) =>
    start(async () => {
      const r = await loadEmailPreviewContext({ businessId, identityId: chosenIdentity === "auto" ? undefined : chosenIdentity });
      if (r.ok) {
        setContext(r.data);
        setError(null);
      } else {
        setContext(null);
        setError(r.error);
      }
    });

  const chosenIdentity: PreviewIdentityOption | null =
    identityId === "auto" ? defaultIdentity(identities) : (identities.find((i) => i.id === identityId) ?? null);
  const live = source === "business" && context !== null;

  const preview = useMemo(() => {
    const identity: PreviewIdentity = (live ? context.identity : chosenIdentity) ?? PLACEHOLDER_IDENTITY;
    return buildEmailPreview({
      kind: "campaign",
      content,
      isCommercial,
      values: live ? toValues(context.variables) : sampleValues(identity),
      identity,
      recipient: live
        ? context.contact
          ? { address: context.contact.address, name: context.contact.name }
          : { address: "no-email-on-file@example.invalid", name: null }
        : SAMPLE_RECIPIENT,
      isSynthetic: live ? context.business.is_synthetic : false,
      hasReplyAddress: true,
      logoUrl: settings.logoUrl,
      appBaseUrl: settings.appBaseUrl,
    });
  }, [content, isCommercial, live, context, chosenIdentity, settings.logoUrl, settings.appBaseUrl]);

  const notices: PreviewNotice[] = [...missingNotice(preview)];
  if (source === "business" && error) notices.push({ tone: "error", title: "The business's values could not be loaded", body: error });
  if (live) {
    const b = context.business;
    if (!context.contact) {
      notices.push({ tone: "warning", title: "No email address on file", body: `${b.name} has no email address, so a campaign would skip it. The recipient shown is a placeholder.` });
    } else if (context.contact.status !== "eligible") {
      notices.push({
        tone: "warning",
        title: context.contact.status === "suppressed" ? "The address is suppressed" : "The address is not eligible for outreach",
        body: context.contact.reasons.join(" ") || "A campaign would not email it.",
      });
    }
    if (b.status !== "active") notices.push({ tone: "warning", title: `${b.name} is ${b.status}`, body: "Campaigns only email active businesses." });
    if (b.is_synthetic) notices.push({ tone: "info", title: "Test business", body: "Its email is marked [Synthetic] and is never delivered to a real address." });
  }
  const identityShown = live ? context.identity : chosenIdentity;
  if (!identityShown) {
    notices.push({ tone: "warning", title: "No sending identity yet", body: "A placeholder sender and footer are shown. Add an identity under Settings › Email." });
  } else if (identityShown.status !== "approved") {
    notices.push({ tone: "warning", title: "Sending identity not approved", body: `Campaigns pause until ${identityShown.label} is approved.` });
  }
  notices.push(...settingsNotices(settings, isCommercial));
  if (source === "sample") {
    notices.push({ tone: "info", title: "Sample values", body: "Real values come from the business, its contact and the sending identity at send time. Choose a business to check them." });
  }

  const toolbar = (
    <div className="flex flex-wrap items-center gap-2">
      <div className="flex items-center rounded-md border bg-card p-0.5" role="group" aria-label="Values to preview with">
        <Button type="button" size="sm" variant={source === "sample" ? "secondary" : "ghost"} aria-pressed={source === "sample"} onClick={() => setSource("sample")}>
          Sample values
        </Button>
        <Button
          type="button"
          size="sm"
          variant={source === "business" ? "secondary" : "ghost"}
          aria-pressed={source === "business"}
          disabled={!canUseBusinessData}
          title={canUseBusinessData ? undefined : "Needs permission to read businesses and contacts"}
          onClick={() => setSource("business")}
        >
          A business
        </Button>
      </div>
      {source === "business" ? (
        <BusinessPicker
          value={business}
          onChange={(b) => {
            setBusiness(b);
            load(b.id, identityId);
          }}
        />
      ) : null}
      {identities.length > 0 ? (
        <Select
          value={identityId}
          onValueChange={(v) => {
            setIdentityId(v);
            if (source === "business" && business) load(business.id, v);
          }}
        >
          <SelectTrigger size="sm" className="max-w-64" aria-label="Sending identity">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="auto">Default identity</SelectItem>
            {identities.map((i) => (
              <SelectItem key={i.id} value={i.id}>
                {i.label} · {i.status.replaceAll("_", " ")}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      ) : null}
      {live && context.contact ? (
        <span className="text-xs text-foreground-lighter">
          To {context.contact.address}
          {context.contact.status === "eligible" ? "" : ` (${context.contact.status})`}
        </span>
      ) : null}
    </div>
  );

  return <EmailPreviewFrame preview={preview} notices={notices} toolbar={toolbar} loading={pending} />;
}

/* -------------------------------------------------------------------------- */
/* Message preview: one queued, held or sent email                            */
/* -------------------------------------------------------------------------- */

function messagePreview(data: EmailMessagePreview, settings: EmailPreviewSettings): EmailPreview {
  return buildEmailPreview({
    kind: data.message.kind,
    content: data.template,
    staffBody: data.message.staff_body,
    conversationSubject: data.message.conversation_subject,
    isCommercial: data.is_commercial ?? true,
    values: toValues(data.variables ?? {}),
    identity: data.identity,
    recipient: { address: data.message.to_address, name: data.message.to_name },
    isSynthetic: data.message.is_synthetic,
    hasReplyAddress: data.has_reply_address,
    logoUrl: settings.logoUrl,
    appBaseUrl: settings.appBaseUrl,
  });
}

/** A "Preview" button for one message: the email as the pre-send gate would compose it. */
export function MessagePreviewButton({ messageId, settings }: { messageId: string; settings: EmailPreviewSettings }) {
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<EmailMessagePreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const preview = useMemo(() => (data ? messagePreview(data, settings) : null), [data, settings]);
  const notices: PreviewNotice[] = [];
  if (preview) notices.push(...missingNotice(preview));
  if (data?.message.sent_at) {
    notices.push({
      tone: "info",
      title: "Composed again from today's records",
      body: "If the business, contact or sending identity changed after it was sent, this differs from what was delivered.",
    });
  }
  if (data?.template) {
    notices.push({ tone: "info", title: `${data.template.template_name}, version ${data.template.version}`, body: `Template version ${data.template.status.replaceAll("_", " ")}.` });
  }
  if (data) notices.push(...settingsNotices(settings, data.is_commercial ?? true));

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next && !data)
          start(async () => {
            const r = await loadEmailMessagePreview(messageId);
            if (r.ok) setData(r.data);
            else setError(r.error);
          });
      }}
    >
      <Button type="button" size="sm" variant="ghost" onClick={() => setOpen(true)}>
        <EyeIcon /> Preview
      </Button>
      <DialogContent className="sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>Email preview</DialogTitle>
          <DialogDescription>As the pre-send gate would compose it. Nothing is sent from here.</DialogDescription>
        </DialogHeader>
        {preview ? (
          <EmailPreviewFrame preview={preview} notices={notices} expandable={false} height="60vh" loading={pending} />
        ) : error ? (
          <p className="text-sm text-destructive">{error}</p>
        ) : (
          <div className="flex justify-center py-10">
            <Spinner />
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
