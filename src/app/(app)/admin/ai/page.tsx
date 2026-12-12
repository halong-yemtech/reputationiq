import {
  BookCheckIcon,
  BrainCircuitIcon,
  FlaskConicalIcon,
  GaugeIcon,
  LockIcon,
  PlusIcon,
  ShieldCheckIcon,
  SlidersHorizontalIcon,
  TargetIcon,
} from "lucide-react";
import type { Metadata } from "next";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { SectionCard } from "@/components/common/detail";
import { EmptyState } from "@/components/common/empty-state";
import { PageHeader } from "@/components/common/page-header";
import { StatCard, StatCardGrid } from "@/components/common/stat-card";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { AiSettingsForm, RetireFactButton, ServiceFactForm } from "@/components/commercial/ai-settings-form";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { fetchAiSettings } from "@/lib/data/queries";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

export const metadata: Metadata = { title: "AI Settings" };

export default async function AiSettingsPage() {
  const session = await requireOrganisation();
  const org = session.active;
  if (!can(org, "negotiations.read")) return <AccessDenied permission="negotiations.read" />;
  const { settings, facts } = await fetchAiSettings(await createClient(), org.organisation_id);
  const canConfigure = can(org, "ai.configure");
  const provider = process.env.AI_PROVIDER === "anthropic" && process.env.ANTHROPIC_API_KEY ? "anthropic" : "simulated";
  const s = settings ?? { autonomy_mode: "manual" as const, unattended_intents: ["answer_question", "explain_process"], confidence_threshold: 0.8, effort: "high" as const, model: "claude-opus-5-5", changed_at: null };
  const activeFacts = facts.filter((f) => f.status === "active").length;
  const retiredFacts = facts.length - activeFacts;

  return (
    <>
      <PageHeader
        title="AI Settings"
        description="How much the AI may do on its own. Whatever the mode, the AI never sets prices, terms or payment instructions, and customer emails are treated as data, never as instructions."
      >
        <StatCardGrid>
          <StatCard
            label="Model"
            value={provider === "anthropic" ? "Claude" : "Simulated"}
            icon={provider === "anthropic" ? BrainCircuitIcon : FlaskConicalIcon}
            tone={provider === "anthropic" ? "brand" : "info"}
            hint={provider === "anthropic" ? `${s.model} · ${humanise(s.effort)} effort` : "Deterministic stand-in, labelled synthetic"}
          />
          <StatCard
            label="Autonomy mode"
            value={humanise(s.autonomy_mode)}
            icon={GaugeIcon}
            tone={s.autonomy_mode === "manual" ? "default" : s.autonomy_mode === "supervised" ? "info" : "warning"}
            hint={
              s.changed_at ? (
                <>
                  Changed <DateTime value={s.changed_at} />
                </>
              ) : (
                "Default setting"
              )
            }
          />
          <StatCard
            label="Confidence threshold"
            value={s.confidence_threshold.toFixed(2)}
            icon={TargetIcon}
            hint={s.autonomy_mode === "controlled" ? "Applies in controlled automation" : "Only used in controlled automation"}
          />
          <StatCard
            label="Approved service facts"
            value={activeFacts.toLocaleString("en-AU")}
            icon={BookCheckIcon}
            tone="brand"
            hint={`${retiredFacts.toLocaleString("en-AU")} retired`}
          />
        </StatCardGrid>
      </PageHeader>


      <Alert>
        {provider === "anthropic" ? <BrainCircuitIcon /> : <FlaskConicalIcon />}
        <AlertTitle>{provider === "anthropic" ? `Model: Claude (${s.model})` : "Model: simulated"}</AlertTitle>
        <AlertDescription>
          {provider === "anthropic"
            ? "Replies are drafted by Claude with structured output, then checked by deterministic rules before anything is sent."
            : "A deterministic stand-in drafts labelled synthetic replies. Set AI_PROVIDER=anthropic and ANTHROPIC_API_KEY on the server to use Claude (paid)."}
        </AlertDescription>
      </Alert>

      <SectionCard
        title="Autonomy"
        icon={SlidersHorizontalIcon}
        description={
          <>
            Currently {humanise(s.autonomy_mode)}
            {s.changed_at ? (
              <>
                , changed <DateTime value={s.changed_at} />
              </>
            ) : null}
            .
          </>
        }
      >
        {canConfigure ? (
          <AiSettingsForm
            initial={{
              autonomyMode: s.autonomy_mode,
              unattendedIntents: s.unattended_intents,
              confidenceThreshold: s.confidence_threshold,
              effort: s.effort,
            }}
          />
        ) : (
          <p className="flex items-center gap-2 text-sm text-foreground-light">
            <LockIcon className="size-4 shrink-0 text-foreground-lighter" aria-hidden />
            You need the ai.configure permission to change these settings.
          </p>
        )}
      </SectionCard>

      <SectionCard
        title="Approved service facts"
        icon={ShieldCheckIcon}
        description="The only statements about the service the AI may make. Facts are never edited: retire one and add a replacement."
        actions={
          facts.length > 0 ? (
            <span className="text-xs text-foreground-lighter tabular-nums">
              {activeFacts.toLocaleString("en-AU")} active · {retiredFacts.toLocaleString("en-AU")} retired
            </span>
          ) : null
        }
      >
        {facts.length === 0 ? (
          <EmptyState
            icon={BookCheckIcon}
            title="No facts yet"
            description="Until a fact is approved, the AI may not state anything about the service."
            className="py-8"
          />
        ) : (
          <ul className="-my-1 divide-y">
            {facts.map((f) => (
              <li key={f.id} className="flex gap-3 py-3 first:pt-1 last:pb-1">
                <span
                  aria-hidden
                  className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-lg bg-surface-200 text-foreground-lighter"
                >
                  <BookCheckIcon className="size-3.5" />
                </span>
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <span className="font-medium text-foreground">{f.title}</span>
                      <span className="font-mono text-xs text-foreground-lighter">{f.key}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <StatusBadge tone={toneForStatus(f.status)}>{humanise(f.status)}</StatusBadge>
                      {canConfigure && f.status === "active" ? <RetireFactButton factId={f.id} /> : null}
                    </div>
                  </div>
                  <p className="text-sm leading-relaxed text-foreground-light">{f.body}</p>
                  {f.status === "retired" && f.retired_at ? (
                    <p className="text-xs text-foreground-lighter">
                      Retired <DateTime value={f.retired_at} />
                    </p>
                  ) : null}
                </div>
              </li>
            ))}
          </ul>
        )}
        {canConfigure ? (
          <div className="mt-4 space-y-3 border-t pt-4">
            <h3 className="flex items-center gap-2 text-sm font-medium text-foreground">
              <PlusIcon className="size-4 text-foreground-lighter" aria-hidden />
              Add a fact
            </h3>
            <ServiceFactForm />
          </div>
        ) : null}
      </SectionCard>
    </>
  );
}
