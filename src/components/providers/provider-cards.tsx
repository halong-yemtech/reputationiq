import { ArrowRightIcon, CloudIcon, FileArchiveIcon, FlaskConicalIcon } from "lucide-react";
import Link from "next/link";
import { DateTime } from "@/components/common/date-time";
import { StatusBadge, humanise, type Tone } from "@/components/common/status-badge";
import { Checklist, checklistSummary, type CheckItem } from "@/components/visual/checklist";
import type { AllowedHostRow, ProviderConfigRow } from "@/lib/data/queries";
import { formatAudMicros } from "@/lib/money";
import { PROVIDER_KIND_LABELS } from "@/lib/providers/types";
import { cn } from "@/lib/utils";

const STATUS_ORDER = ["approved", "draft", "suspended", "retired"] as const;
const STATUS_TONE: Record<ProviderConfigRow["status"], Tone> = { approved: "ok", draft: "neutral", suspended: "warning", retired: "neutral" };

function hostOf(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * What a provider still needs before it can be used: approval, a credential
 * and an approved destination. Display only; the server checks each again on
 * every call (and nothing is called in simulation).
 */
export function providerChecklist(p: ProviderConfigRow, hosts: readonly AllowedHostRow[]): CheckItem[] {
  if (p.kind === "file") {
    // A record of imported data: never called, so nothing else applies.
    return [
      {
        key: "approval",
        label: "Accepting imports",
        state: p.status === "approved" ? "done" : p.status === "retired" ? "skip" : "blocked",
        detail: p.status === "approved" ? "Never called: data arrives only as files." : "Takes no more data.",
      },
    ];
  }
  const simulated = p.kind === "mock";
  const host = hostOf(p.base_url);
  const allowed = host !== null && hosts.some((h) => h.host.toLowerCase() === host);
  return [
    {
      key: "approval",
      label: "Approved for use",
      state: p.status === "approved" ? "done" : p.status === "suspended" ? "blocked" : p.status === "retired" ? "skip" : "todo",
      detail: p.status === "draft" ? "A draft is not used until it is approved." : p.status === "suspended" ? "Suspended: no calls are made." : undefined,
    },
    {
      key: "credential",
      label: "Credential",
      state: simulated || p.auth_type === "none" ? "skip" : p.credential_set_at ? "done" : "todo",
      detail: simulated ? "Simulated: none needed." : p.auth_type === "none" ? "This provider needs none." : p.credential_set_at ? undefined : "Enter the key on the provider's page.",
    },
    {
      key: "destination",
      label: "Approved destination",
      state: simulated ? "skip" : allowed ? "done" : "blocked",
      detail: simulated ? "Simulated: no network calls." : host ? (allowed ? host : `${host} is not on the approved list below.`) : "No valid address set.",
    },
  ];
}

/** Providers as cards, most usable first: status, what each still needs, its limits. */
export function ProviderCards({ providers, hosts }: { providers: readonly ProviderConfigRow[]; hosts: readonly AllowedHostRow[] }) {
  const sorted = [...providers].sort(
    (a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) || a.priority - b.priority || a.key.localeCompare(b.key),
  );
  return (
    <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {sorted.map((p) => {
        const checks = providerChecklist(p, hosts);
        const summary = checklistSummary(checks);
        const Icon = p.kind === "mock" ? FlaskConicalIcon : p.kind === "file" ? FileArchiveIcon : CloudIcon;
        return (
          <li key={p.id} className={cn("flex flex-col rounded-xl border bg-card shadow-card", p.status === "retired" && "opacity-70")}>
            <div className="flex items-start gap-3 px-4 pt-4">
              <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-surface-200 text-foreground-light">
                <Icon className="size-4" />
              </span>
              <div className="min-w-0 flex-1">
                <div className="flex items-start justify-between gap-2">
                  <Link href={`/admin/integrations/${p.id}`} className="truncate text-sm font-semibold text-foreground hover:text-brand-link hover:underline">
                    {p.name}
                  </Link>
                  <StatusBadge tone={STATUS_TONE[p.status]}>{humanise(p.status)}</StatusBadge>
                </div>
                <p className="truncate text-xs text-foreground-lighter">
                  <span className="font-mono">{p.key}</span> · {PROVIDER_KIND_LABELS[p.kind]} · priority {p.priority}
                </p>
              </div>
            </div>
            <div className="px-4 pt-3">
              <div className="mb-2 flex items-center justify-between text-[11px] text-foreground-lighter">
                <span className="font-medium tracking-wide uppercase">Ready to use</span>
                <span className="tabular-nums">
                  {summary.total === 0 ? "Nothing needed" : `${summary.done} of ${summary.total}`}
                </span>
              </div>
              <Checklist items={checks} />
            </div>
            <dl className="mt-auto grid grid-cols-2 gap-2 border-t px-4 py-3 text-xs">
              <div>
                <dt className="text-foreground-lighter">Daily limit</dt>
                <dd className="font-medium text-foreground tabular-nums">{formatAudMicros(p.daily_limit_micros)}</dd>
              </div>
              <div>
                <dt className="text-foreground-lighter">Monthly limit</dt>
                <dd className="font-medium text-foreground tabular-nums">{formatAudMicros(p.monthly_limit_micros)}</dd>
              </div>
            </dl>
            <Link
              href={`/admin/integrations/${p.id}`}
              className="flex items-center justify-between rounded-b-xl border-t px-4 py-2 text-xs text-foreground-lighter transition-colors outline-none hover:bg-surface-75 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
            >
              <span>
                Updated <DateTime value={p.updated_at} />
              </span>
              <span className="inline-flex items-center gap-1 font-medium">
                Open <ArrowRightIcon aria-hidden className="size-3" />
                <span className="sr-only">{p.name}</span>
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
