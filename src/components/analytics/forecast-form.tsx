"use client";

import { CircleAlertIcon, PlayIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { SCENARIO_LABELS } from "@/lib/analytics/labels";
import { requestForecast } from "@/server/actions/analytics";

/**
 * Requests a Monte Carlo forecast. The database snapshots the measured inputs
 * at request time and a background job runs the simulation, so the same run
 * can always be reproduced from its inputs and seed.
 */
export function ForecastForm({ maxIterations }: { maxIterations: number }) {
  const router = useRouter();
  const [values, setValues] = useState({
    name: "",
    discovered: "1000",
    scenario: "baseline",
    iterations: String(Math.min(10_000, maxIterations)),
    seed: "",
    target: "",
  });
  const [errors, setErrors] = useState<Record<string, string[]>>({});
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const set = (key: keyof typeof values) => (e: React.ChangeEvent<HTMLInputElement>) => setValues((v) => ({ ...v, [key]: e.target.value }));

  const input = (key: keyof typeof values, label: string, hint?: string, inputMode?: "numeric" | "decimal") => (
    <Field data-invalid={Boolean(errors[key])}>
      <FieldLabel htmlFor={`fc-${key}`}>{label}</FieldLabel>
      <Input id={`fc-${key}`} value={values[key]} onChange={set(key)} inputMode={inputMode} maxLength={key === "name" ? 120 : 20} autoComplete="off" />
      {hint ? <FieldDescription>{hint}</FieldDescription> : null}
      <FieldError>{errors[key]?.[0]}</FieldError>
    </Field>
  );

  return (
    <form
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        start(async () => {
          setErrors({});
          setError(null);
          const r = await requestForecast(values);
          if (r.ok) {
            toast.success("Forecast queued. It runs in the background.");
            router.push(`/analytics/monte-carlo/${r.data}`);
          } else {
            setErrors(r.fieldErrors ?? {});
            setError(r.error);
          }
        });
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {input("name", "Name")}
        {input("discovered", "Businesses to discover", "The size of the discovery effort being forecast.", "numeric")}
        <Field>
          <FieldLabel htmlFor="fc-scenario">Scenario</FieldLabel>
          <Select value={values.scenario} onValueChange={(v) => setValues((s) => ({ ...s, scenario: v }))}>
            <SelectTrigger id="fc-scenario">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {Object.entries(SCENARIO_LABELS).map(([key, label]) => (
                <SelectItem key={key} value={key}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        {input("iterations", "Iterations", `100 to ${maxIterations.toLocaleString("en-AU")}.`, "numeric")}
        {input("seed", "Seed (optional)", "Reuse a seed to reproduce a run exactly.", "numeric")}
        {input("target", "Target contribution in AUD (optional)", "Adds the probability of reaching it.", "decimal")}
      </div>
      {error ? (
        <Alert variant="destructive">
          <CircleAlertIcon />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      <div className="flex items-center justify-end border-t pt-4">
        <Button type="submit" disabled={pending}>
          {pending ? <Spinner className="text-current" /> : <PlayIcon />}
          {pending ? "Queuing…" : "Run forecast"}
        </Button>
      </div>
    </form>
  );
}
