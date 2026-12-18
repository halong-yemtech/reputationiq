"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { PlusIcon, PowerIcon, PowerOffIcon } from "lucide-react";
import { useState, useTransition } from "react";
import { Controller, useForm, useWatch } from "react-hook-form";
import { toast } from "sonner";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { EmptyState } from "@/components/common/empty-state";
import { ReasonDialog } from "@/components/common/reason-dialog";
import { StatusBadge } from "@/components/common/status-badge";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { ExclusionRuleRow } from "@/lib/data/queries";
import {
  EXCLUSION_KIND_HINTS,
  EXCLUSION_KIND_LABELS,
  EXCLUSION_KINDS,
  EXCLUSION_REASON_LABELS,
  exclusionReasonLabel,
} from "@/lib/email/programme";
import { exclusionRuleSchema, type ExclusionRuleValues } from "@/lib/validation/schemas";
import { addOutreachExclusionRule, setOutreachExclusionRuleActive } from "@/server/actions/outreach";

const n = (v: number) => v.toLocaleString("en-AU");

function TurnOnButton({ ruleId }: { ruleId: string }) {
  const [pending, start] = useTransition();
  return (
    <Button
      size="sm"
      variant="outline"
      loading={pending}
      onClick={() =>
        start(async () => {
          const r = await setOutreachExclusionRuleActive({ ruleId, active: true });
          if (r.ok) toast.success("Rule turned on. Matching businesses are skipped again.");
          else toast.error(r.error);
        })
      }
    >
      <PowerIcon /> Turn on
    </Button>
  );
}

function AddRuleForm({ organisationId, onDone }: { organisationId: string; onDone: () => void }) {
  const form = useForm<ExclusionRuleValues>({
    resolver: zodResolver(exclusionRuleSchema),
    defaultValues: { organisationId, kind: "name_keyword", value: "", reasonKey: "enterprise", label: "" },
  });
  const errors = form.formState.errors;
  const kind = useWatch({ control: form.control, name: "kind" });
  const submit = form.handleSubmit(async (values) => {
    const r = await addOutreachExclusionRule(values);
    if (r.ok) {
      toast.success("Rule added. It applies to every programme from the next business taken.");
      form.reset({ organisationId, kind: values.kind, value: "", reasonKey: values.reasonKey, label: "" });
      onDone();
    } else {
      toast.error(r.error);
      for (const [k, msgs] of Object.entries(r.fieldErrors ?? {})) form.setError(k as never, { message: msgs[0] });
    }
  });
  return (
    <form onSubmit={submit} className="grid gap-3 rounded-lg border bg-surface-100 p-4 md:grid-cols-2">
      <Field data-invalid={Boolean(errors.kind)}>
        <FieldLabel htmlFor="ex-kind">Matches</FieldLabel>
        <Controller
          control={form.control}
          name="kind"
          render={({ field }) => (
            <Select value={field.value} onValueChange={field.onChange}>
              <SelectTrigger id="ex-kind" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {EXCLUSION_KINDS.map((k) => (
                  <SelectItem key={k} value={k}>
                    {EXCLUSION_KIND_LABELS[k]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        />
        <FieldDescription>{EXCLUSION_KIND_HINTS[kind]}</FieldDescription>
      </Field>
      <Field data-invalid={Boolean(errors.value)}>
        <FieldLabel htmlFor="ex-value">Value</FieldLabel>
        <Input id="ex-value" {...form.register("value")} />
        <FieldError errors={[errors.value]} />
      </Field>
      <Field data-invalid={Boolean(errors.label)}>
        <FieldLabel htmlFor="ex-label">Label</FieldLabel>
        <Input id="ex-label" placeholder="For example: Coles" {...form.register("label")} />
        <FieldError errors={[errors.label]} />
      </Field>
      <Field data-invalid={Boolean(errors.reasonKey)}>
        <FieldLabel htmlFor="ex-reason">Reason</FieldLabel>
        <Input id="ex-reason" list="ex-reasons" {...form.register("reasonKey")} />
        <datalist id="ex-reasons">
          {Object.keys(EXCLUSION_REASON_LABELS).map((k) => (
            <option key={k} value={k} />
          ))}
        </datalist>
        <FieldDescription>Skipped businesses are counted under this reason, such as law_firm or enterprise.</FieldDescription>
        <FieldError errors={[errors.reasonKey]} />
      </Field>
      <div className="md:col-span-2">
        <Button type="submit" loading={form.formState.isSubmitting}>
          <PlusIcon /> Add rule
        </Button>
      </div>
    </form>
  );
}

function ruleValue(r: ExclusionRuleRow): string {
  return r.kind === "chain" ? `${r.value}+ businesses` : r.value;
}

/**
 * The organisation's exclusion rules: shared by every programme, applied when a cycle's queue is
 * filled and again when each business is taken and sent (docs/OUTREACH_PROGRAMME.md §6).
 */
export function ExclusionRules({
  organisationId,
  rules,
  canManage,
}: {
  organisationId: string;
  rules: ExclusionRuleRow[];
  canManage: boolean;
}) {
  const [adding, setAdding] = useState(false);
  const kinds = [...new Set(rules.map((r) => r.kind))];
  const reasons = [...new Set(rules.map((r) => r.reason_key))].sort();
  const rows: DataRow[] = rules.map((r) => ({
    id: r.id,
    search: `${r.label} ${r.value} ${EXCLUSION_KIND_LABELS[r.kind]} ${exclusionReasonLabel(r.reason_key)}`,
    facets: { kind: r.kind, reason: r.reason_key, state: r.active ? "on" : "off" },
    sort: { label: r.label, value: r.value, matches: r.active ? r.match_count : null },
    export: { kind: EXCLUSION_KIND_LABELS[r.kind], reason: exclusionReasonLabel(r.reason_key), state: r.active ? "On" : "Off" },
    cells: {
      label: (
        <span className="block">
          <span className="line-clamp-2 font-medium text-foreground">{r.label}</span>
          <span className="block truncate text-xs text-foreground-lighter">
            {EXCLUSION_KIND_LABELS[r.kind]} · <code>{ruleValue(r)}</code>
          </span>
        </span>
      ),
      kind: <span className="text-foreground-light">{EXCLUSION_KIND_LABELS[r.kind]}</span>,
      value: <code className="text-xs">{ruleValue(r)}</code>,
      reason: exclusionReasonLabel(r.reason_key),
      matches: !r.active ? (
        "—"
      ) : r.match_count === null ? (
        <span className="text-xs text-foreground-lighter">Counting…</span>
      ) : (
        <span className="tabular-nums">{n(r.match_count)}</span>
      ),
      state: r.active ? <StatusBadge tone="ok">On</StatusBadge> : <StatusBadge tone="neutral">Off</StatusBadge>,
      actions: !canManage ? null : r.active ? (
        <ReasonDialog
          trigger={
            <Button size="sm" variant="ghost">
              <PowerOffIcon /> Turn off
            </Button>
          }
          title={`Turn off “${r.label}”`}
          description="Businesses this rule matches can then be emailed by every programme. Say why; the reason is kept in the audit log."
          confirmLabel="Turn off"
          required
          destructive
          onConfirm={async (reason) => {
            const res = await setOutreachExclusionRuleActive({ ruleId: r.id, active: false, reason });
            if (res.ok) toast.success("Rule turned off.");
            return res;
          }}
        />
      ) : (
        <TurnOnButton ruleId={r.id} />
      ),
    },
  }));
  return (
    <div className="space-y-3">
      {canManage ? (
        <div className="flex justify-end">
          <Button variant="outline" size="sm" onClick={() => setAdding((v) => !v)} aria-expanded={adding}>
            <PlusIcon /> {adding ? "Close" : "Add a rule"}
          </Button>
        </div>
      ) : null}
      {adding ? <AddRuleForm organisationId={organisationId} onDone={() => setAdding(false)} /> : null}
      <DataTable
        noun="rules"
        searchPlaceholder="Label, value or reason"
        pageSize={10}
        analysis={false}
        columns={[
          // The kind and value show under each rule's label, so the table fits beside the programme's side column.
          { key: "label", header: "Rule", sortable: true, className: "min-w-44 max-w-72 whitespace-normal" },
          { key: "kind", header: "Matches", hidden: true },
          { key: "value", header: "Value", sortable: true, hidden: true },
          { key: "reason", header: "Reason" },
          { key: "matches", header: "Businesses matched", align: "right", sortable: true, format: "count" },
          { key: "state", header: "State" },
          { key: "actions", header: "Actions", align: "right", srOnlyHeader: true },
        ]}
        facets={[
          { key: "reason", label: "Reason", allLabel: "Any reason", options: reasons.map((k) => ({ value: k, label: exclusionReasonLabel(k) })) },
          { key: "kind", label: "Matches", allLabel: "Any kind", options: kinds.map((k) => ({ value: k, label: EXCLUSION_KIND_LABELS[k] })) },
          { key: "state", label: "State", allLabel: "On and off", options: [{ value: "on", label: "On" }, { value: "off", label: "Off" }] },
        ]}
        rows={rows}
        defaultSort={{ key: "matches", dir: "desc" }}
        empty={<EmptyState title="No exclusion rules" description="Every business in a programme's audience can be emailed." />}
      />
    </div>
  );
}
