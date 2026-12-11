import type { Metadata } from "next";
import { AccessDenied } from "@/components/common/access-denied";
import { DateTime } from "@/components/common/date-time";
import { PageHeader } from "@/components/common/page-header";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { AiSettingsForm, RetireFactButton, ServiceFactForm } from "@/components/commercial/ai-settings-form";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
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

  return (
    <>
      <PageHeader
        title="AI Settings"
        description="How much the AI may do on its own. Whatever the mode, the AI never sets prices, terms or payment instructions, and customer emails are treated as data, never as instructions."
      />
      <Alert>
        <AlertTitle>{provider === "anthropic" ? `Model: Claude (${s.model})` : "Model: simulated"}</AlertTitle>
        <AlertDescription>
          {provider === "anthropic"
            ? "Replies are drafted by Claude with structured output, then checked by deterministic rules before anything is sent."
            : "A deterministic stand-in drafts labelled synthetic replies. Set AI_PROVIDER=anthropic and ANTHROPIC_API_KEY on the server to use Claude (paid)."}
        </AlertDescription>
      </Alert>
      <Card>
        <CardHeader>
          <CardTitle>Autonomy</CardTitle>
          <CardDescription>
            Currently {humanise(s.autonomy_mode)}
            {s.changed_at ? (
              <>
                , changed <DateTime value={s.changed_at} />
              </>
            ) : null}
            .
          </CardDescription>
        </CardHeader>
        <CardContent>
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
            <p className="text-sm text-foreground-light">You need the ai.configure permission to change these settings.</p>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>Approved service facts</CardTitle>
          <CardDescription>The only statements about the service the AI may make. Facts are never edited: retire one and add a replacement.</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {facts.length === 0 ? <p className="text-sm text-foreground-light">No facts yet.</p> : null}
          {facts.map((f) => (
            <div key={f.id} className="space-y-1 border-b pb-3 last:border-b-0">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium">
                  {f.title} <span className="font-mono text-xs text-foreground-lighter">{f.key}</span>
                </span>
                <span className="flex items-center gap-2">
                  <StatusBadge tone={toneForStatus(f.status)}>{humanise(f.status)}</StatusBadge>
                  {canConfigure && f.status === "active" ? <RetireFactButton factId={f.id} /> : null}
                </span>
              </div>
              <p className="text-sm text-foreground-light">{f.body}</p>
            </div>
          ))}
          {canConfigure ? <ServiceFactForm /> : null}
        </CardContent>
      </Card>
    </>
  );
}
