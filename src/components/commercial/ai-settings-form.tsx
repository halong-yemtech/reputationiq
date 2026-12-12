"use client";

import { ArchiveIcon, PlusIcon, SaveIcon } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldError, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { UNATTENDED_INTENT_CHOICES } from "@/lib/validation/schemas";
import { retireServiceFact, saveAiSettings, saveServiceFact } from "@/server/actions/commercial";

type Mode = "manual" | "supervised" | "controlled";
type Effort = "low" | "medium" | "high" | "xhigh" | "max";
type Intent = (typeof UNATTENDED_INTENT_CHOICES)[number];

const MODES: Record<Mode, string> = {
  manual: "Manual: every AI reply is a draft a person sends.",
  supervised: "Supervised: only the low-risk intents ticked below send without approval; everything else waits.",
  controlled: "Controlled automation: replies at or above the confidence threshold send without approval when they pass every check.",
};

export function AiSettingsForm({
  initial,
}: {
  initial: { autonomyMode: Mode; unattendedIntents: string[]; confidenceThreshold: number; effort: Effort };
}) {
  const [mode, setMode] = useState<Mode>(initial.autonomyMode);
  const [intents, setIntents] = useState<Intent[]>(initial.unattendedIntents.filter((i): i is Intent => (UNATTENDED_INTENT_CHOICES as readonly string[]).includes(i)));
  const [threshold, setThreshold] = useState(initial.confidenceThreshold.toFixed(2));
  const [effort, setEffort] = useState<Effort>(initial.effort);
  const [reason, setReason] = useState("");
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [pending, start] = useTransition();
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          setErrors({});
          const r = await saveAiSettings({ autonomyMode: mode, unattendedIntents: intents, confidenceThreshold: threshold, effort, reason });
          if (r.ok) {
            toast.success("AI settings saved.");
            setReason("");
          } else setErrors(r.fieldErrors ?? { form: [r.error] });
        });
      }}
    >
      <Field>
        <FieldLabel>Autonomy mode</FieldLabel>
        <Select value={mode} onValueChange={(v) => setMode(v as Mode)}>
          <SelectTrigger aria-label="Autonomy mode" className="w-72">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="manual">Manual</SelectItem>
            <SelectItem value="supervised">Supervised</SelectItem>
            <SelectItem value="controlled">Controlled automation</SelectItem>
          </SelectContent>
        </Select>
        <FieldDescription>{MODES[mode]} Escalations, blocked proposals, taken-over conversations and paused kill switches always wait for a person.</FieldDescription>
      </Field>
      {mode === "supervised" ? (
        <FieldSet>
          <FieldLegend variant="label">Intents that may send without approval</FieldLegend>
          <div className="grid gap-2 sm:grid-cols-2">
            {UNATTENDED_INTENT_CHOICES.map((i) => (
              <Field key={i} orientation="horizontal">
                <Checkbox
                  id={`intent-${i}`}
                  checked={intents.includes(i)}
                  onCheckedChange={(c) => setIntents((s) => (c === true ? [...s, i] : s.filter((x) => x !== i)))}
                />
                <FieldLabel htmlFor={`intent-${i}`} className="font-normal">
                  {i.replace(/_/g, " ")}
                </FieldLabel>
              </Field>
            ))}
          </div>
          <FieldDescription>Quotes and discounts are always one of the computed price options, but ticking them lets the AI send prices unattended.</FieldDescription>
        </FieldSet>
      ) : null}
      {mode === "controlled" ? (
        <Field data-invalid={Boolean(errors.confidenceThreshold)} className="w-48">
          <FieldLabel htmlFor="ai-threshold">Confidence threshold</FieldLabel>
          <Input id="ai-threshold" inputMode="decimal" value={threshold} onChange={(e) => setThreshold(e.target.value)} />
          <FieldError>{errors.confidenceThreshold?.[0]}</FieldError>
        </Field>
      ) : null}
      <Field className="w-48">
        <FieldLabel>Reasoning effort</FieldLabel>
        <Select value={effort} onValueChange={(v) => setEffort(v as Effort)}>
          <SelectTrigger aria-label="Reasoning effort">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {(["low", "medium", "high", "xhigh", "max"] as const).map((e) => (
              <SelectItem key={e} value={e}>
                {e}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <FieldDescription>Used when the Claude provider is configured. Higher costs more per reply.</FieldDescription>
      </Field>
      <Field data-invalid={Boolean(errors.reason)}>
        <FieldLabel htmlFor="ai-reason">Reason for the change</FieldLabel>
        <Textarea id="ai-reason" rows={2} value={reason} onChange={(e) => setReason(e.target.value)} />
        <FieldError>{errors.reason?.[0]}</FieldError>
      </Field>
      {errors.form ? <p className="text-sm text-destructive">{errors.form[0]}</p> : null}
      <Button type="submit" disabled={pending}>
        <SaveIcon /> Save settings
      </Button>
    </form>
  );
}

export function ServiceFactForm() {
  const [key, setKey] = useState("");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [pending, start] = useTransition();
  return (
    <form
      className="grid gap-3 sm:grid-cols-2"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          setErrors({});
          const r = await saveServiceFact({ key, title, body });
          if (r.ok) {
            toast.success("Fact added. The AI may cite it from the next draft.");
            setKey("");
            setTitle("");
            setBody("");
          } else setErrors(r.fieldErrors ?? { form: [r.error] });
        });
      }}
    >
      <Field data-invalid={Boolean(errors.key)}>
        <FieldLabel htmlFor="fact-key">Key</FieldLabel>
        <Input id="fact-key" placeholder="how_it_works" value={key} onChange={(e) => setKey(e.target.value)} />
        <FieldError>{errors.key?.[0]}</FieldError>
      </Field>
      <Field data-invalid={Boolean(errors.title)}>
        <FieldLabel htmlFor="fact-title">Title</FieldLabel>
        <Input id="fact-title" value={title} onChange={(e) => setTitle(e.target.value)} />
        <FieldError>{errors.title?.[0]}</FieldError>
      </Field>
      <Field className="sm:col-span-2" data-invalid={Boolean(errors.body)}>
        <FieldLabel htmlFor="fact-body">Text</FieldLabel>
        <Textarea id="fact-body" rows={3} maxLength={2000} value={body} onChange={(e) => setBody(e.target.value)} />
        <FieldDescription>Only approved facts are given to the AI; it may not state anything else about the service.</FieldDescription>
        <FieldError>{errors.body?.[0]}</FieldError>
      </Field>
      {errors.form ? <p className="text-sm text-destructive sm:col-span-2">{errors.form[0]}</p> : null}
      <div>
        <Button type="submit" disabled={pending}>
          <PlusIcon /> Add fact
        </Button>
      </div>
    </form>
  );
}

export function RetireFactButton({ factId }: { factId: string }) {
  const [pending, start] = useTransition();
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={pending}
      onClick={() =>
        start(async () => {
          const r = await retireServiceFact(factId);
          if (r.ok) toast.success("Fact retired.");
          else toast.error(r.error);
        })
      }
    >
      <ArchiveIcon /> Retire
    </Button>
  );
}
