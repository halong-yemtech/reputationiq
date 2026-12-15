"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useRouter } from "next/navigation";
import { Controller, useForm, useWatch, type Control, type FieldPath, type UseFormRegister } from "react-hook-form";
import { toast } from "sonner";
import type { z } from "zod";
import { humanise } from "@/components/common/status-badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import type { CapabilityRow, ProviderConfigRow } from "@/lib/data/queries";
import { microsToAudInput } from "@/lib/money";
import { CAPABILITY_INFO, DATA_USE_LABELS } from "@/lib/providers/capabilities";
import type { MockSettings } from "@/lib/providers/mock/provider";
import { CAPABILITIES, DATA_USES, type Capability } from "@/lib/providers/types";
import { AUTH_TYPES, PAGINATION_METHODS, providerFormSchema } from "@/lib/validation/schemas";
import { saveProviderConfig } from "@/server/actions/providers";
import { MappingTester } from "./mapping-tester";

type ProviderInput = z.input<typeof providerFormSchema>;
type CapabilityInput = ProviderInput["capabilities"][number];

const AUTH_LABELS: Record<(typeof AUTH_TYPES)[number], string> = {
  none: "None",
  api_key_header: "API key in a header",
  api_key_query: "API key in the query string",
  bearer: "Bearer token",
  basic: "Basic authentication",
  oauth2_client_credentials: "OAuth 2 client credentials",
};

const NEW_ENABLED: readonly Capability[] = ["search_businesses", "get_business_details", "refresh_business"];

function capabilityDefaults(rows: CapabilityRow[]): CapabilityInput[] {
  return CAPABILITIES.map((capability) => {
    const row = rows.find((r) => r.capability === capability);
    if (!row) {
      const enabled = NEW_ENABLED.includes(capability);
      return {
        capability,
        isEnabled: enabled,
        endpointPath: "",
        httpMethod: "GET",
        pagination: capability === "search_businesses" ? "cursor" : "none",
        costPerRequest: "0",
        permittedUses: enabled ? ["discovery", "display"] : [],
        mayStore: false,
        retentionDays: "",
        freshnessHours: "24",
        responseMapping: "",
        requestParams: "",
        paginationParams: "",
      };
    }
    return {
      capability,
      isEnabled: row.is_enabled,
      endpointPath: row.endpoint_path ?? "",
      httpMethod: row.http_method === "POST" ? "POST" : "GET",
      pagination: (PAGINATION_METHODS as readonly string[]).includes(row.pagination)
        ? (row.pagination as (typeof PAGINATION_METHODS)[number])
        : "none",
      costPerRequest: microsToAudInput(row.cost_micros_per_request),
      permittedUses: row.permitted_uses,
      mayStore: row.may_store,
      retentionDays: row.retention_days ? String(row.retention_days) : "",
      freshnessHours: String(Math.round((row.freshness_seconds / 3600) * 100) / 100),
      responseMapping: Object.keys(row.response_mapping).length ? JSON.stringify(row.response_mapping, null, 2) : "",
      requestParams: Object.keys(row.request_params).length ? JSON.stringify(row.request_params, null, 2) : "",
      paginationParams: Object.keys(row.pagination_params).length ? JSON.stringify(row.pagination_params) : "",
    };
  });
}

function defaults(
  organisationId: string,
  provider: ProviderConfigRow | null,
  capabilities: CapabilityRow[],
  mockDefaults: MockSettings,
): ProviderInput {
  const mock = { ...mockDefaults, ...(provider?.mock_settings ?? {}) } as MockSettings;
  return {
    organisationId,
    providerConfigId: provider?.id,
    key: provider?.key ?? "",
    // File sources are never edited here (the detail page shows them read-only).
    kind: provider && provider.kind !== "file" ? provider.kind : "http",
    name: provider?.name ?? "",
    priority: String(provider?.priority ?? 100),
    baseUrl: provider?.base_url ?? "https://",
    authType: (AUTH_TYPES as readonly string[]).includes(provider?.auth_type ?? "")
      ? (provider!.auth_type as (typeof AUTH_TYPES)[number])
      : "api_key_header",
    authParamName: provider?.auth_param_name ?? "",
    timeoutMs: String(provider?.timeout_ms ?? 10_000),
    rateLimitPerMinute: String(provider?.rate_limit_per_minute ?? 60),
    rateLimitPerDay: String(provider?.rate_limit_per_day ?? 5_000),
    maxConcurrency: String(provider?.max_concurrency ?? 2),
    currency: provider?.currency ?? "AUD",
    fxRateToAud: provider && provider.currency !== "AUD" ? String(provider.fx_rate_to_aud) : "",
    dailyLimitAud: microsToAudInput(provider?.daily_limit_micros ?? 20_000_000),
    monthlyLimitAud: microsToAudInput(provider?.monthly_limit_micros ?? 200_000_000),
    storePlaceIds: provider?.store_place_ids ?? false,
    notes: provider?.notes ?? "",
    mock: {
      seed: String(mock.seed),
      businessesPerSegment: String(mock.businesses_per_segment),
      failureRate: String(mock.failure_rate),
      rateLimitRate: String(mock.rate_limit_rate),
      latencyMs: String(mock.latency_ms),
      duplicateRate: String(mock.duplicate_rate),
      missingReviewRate: String(mock.missing_review_rate),
      downtime: mock.downtime,
    },
    capabilities: capabilityDefaults(capabilities),
  };
}

function TextField({
  name,
  label,
  register,
  error,
  description,
  ...input
}: {
  name: FieldPath<ProviderInput>;
  label: string;
  register: UseFormRegister<ProviderInput>;
  error?: { message?: string };
  description?: string;
} & Omit<React.ComponentProps<"input">, "name">) {
  return (
    <Field data-invalid={Boolean(error)}>
      <FieldLabel htmlFor={name}>{label}</FieldLabel>
      <Input id={name} aria-invalid={Boolean(error)} {...input} {...register(name)} />
      {description ? <FieldDescription>{description}</FieldDescription> : null}
      <FieldError errors={[error]} />
    </Field>
  );
}

function CapabilityEditor({
  index,
  control,
  register,
  isHttp,
  errors,
}: {
  index: number;
  control: Control<ProviderInput>;
  register: UseFormRegister<ProviderInput>;
  isHttp: boolean;
  errors?: Partial<Record<keyof CapabilityInput, { message?: string }>>;
}) {
  const capability = CAPABILITIES[index]!;
  const info = CAPABILITY_INFO[capability];
  const base = `capabilities.${index}` as const;
  const [enabled, mayStore, uses, mapping] = useWatch({
    control,
    name: [`${base}.isEnabled`, `${base}.mayStore`, `${base}.permittedUses`, `${base}.responseMapping`],
  });
  return (
    <div className="space-y-4 px-4 py-4">
      <Field orientation="horizontal">
        <Controller
          control={control}
          name={`${base}.isEnabled`}
          render={({ field }) => <Switch id={`${base}.isEnabled`} checked={field.value} onCheckedChange={field.onChange} />}
        />
        <div className="flex-1">
          <FieldLabel htmlFor={`${base}.isEnabled`}>{info.label}</FieldLabel>
          <p className="text-xs text-foreground-light">{info.description}</p>
        </div>
      </Field>
      {enabled ? (
        <div className="space-y-4 border-l-2 border-border-strong pl-4">
          <div className="grid gap-4 md:grid-cols-3">
            <TextField
              name={`${base}.costPerRequest`}
              label="Cost per request (AUD)"
              inputMode="decimal"
              register={register}
              error={errors?.costPerRequest}
            />
            <TextField
              name={`${base}.freshnessHours`}
              label="Fresh for (hours)"
              inputMode="decimal"
              register={register}
              error={errors?.freshnessHours}
              description="Results this recent are not fetched again."
            />
            {isHttp ? (
              <Field>
                <FieldLabel htmlFor={`${base}.pagination`}>Pagination</FieldLabel>
                <Controller
                  control={control}
                  name={`${base}.pagination`}
                  render={({ field }) => (
                    <Select value={field.value} onValueChange={field.onChange}>
                      <SelectTrigger id={`${base}.pagination`}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {PAGINATION_METHODS.map((m) => (
                          <SelectItem key={m} value={m}>
                            {humanise(m)}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                />
              </Field>
            ) : null}
          </div>
          <FieldSet>
            <FieldLegend variant="label">Allowed data uses</FieldLegend>
            <FieldDescription>
              Only what the provider&apos;s licence permits. Data is never used for a purpose that is not ticked here.
            </FieldDescription>
            <Controller
              control={control}
              name={`${base}.permittedUses`}
              render={({ field }) => (
                <div data-slot="checkbox-group" className="flex flex-wrap gap-x-5 gap-y-2">
                  {DATA_USES.map((use) => (
                    <Field key={use} orientation="horizontal" className="w-auto">
                      <Checkbox
                        id={`${base}.use.${use}`}
                        checked={field.value.includes(use)}
                        onCheckedChange={(checked) =>
                          field.onChange(checked === true ? [...field.value, use] : field.value.filter((u) => u !== use))
                        }
                      />
                      <FieldLabel htmlFor={`${base}.use.${use}`} className="font-normal">
                        {DATA_USE_LABELS[use]}
                      </FieldLabel>
                    </Field>
                  ))}
                </div>
              )}
            />
            {uses.includes("ml_training") ? (
              <p className="text-xs text-warning">
                Tick model training only if the provider&apos;s terms explicitly allow it. Content sourced from Google must
                not be used for training unless its terms allow that use.
              </p>
            ) : null}
          </FieldSet>
          <div className="grid gap-4 md:grid-cols-3 md:items-start">
            <Field orientation="horizontal" className="md:col-span-2">
              <Controller
                control={control}
                name={`${base}.mayStore`}
                render={({ field }) => <Switch id={`${base}.mayStore`} checked={field.value} onCheckedChange={field.onChange} />}
              />
              <FieldLabel htmlFor={`${base}.mayStore`} className="font-normal">
                The licence permits storing results
              </FieldLabel>
            </Field>
            {mayStore ? (
              <TextField
                name={`${base}.retentionDays`}
                label="Keep for (days)"
                inputMode="numeric"
                register={register}
                error={errors?.retentionDays}
              />
            ) : null}
          </div>
          {isHttp ? (
            <>
              <div className="grid gap-4 md:grid-cols-[1fr_8rem]">
                <TextField
                  name={`${base}.endpointPath`}
                  label="Endpoint path"
                  placeholder="/v1/businesses/search"
                  register={register}
                  error={errors?.endpointPath}
                />
                <Field>
                  <FieldLabel htmlFor={`${base}.httpMethod`}>Method</FieldLabel>
                  <Controller
                    control={control}
                    name={`${base}.httpMethod`}
                    render={({ field }) => (
                      <Select value={field.value} onValueChange={field.onChange}>
                        <SelectTrigger id={`${base}.httpMethod`}>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="GET">GET</SelectItem>
                          <SelectItem value="POST">POST</SelectItem>
                        </SelectContent>
                      </Select>
                    )}
                  />
                </Field>
              </div>
              <Field data-invalid={Boolean(errors?.responseMapping)}>
                <div className="flex items-center justify-between gap-2">
                  <FieldLabel htmlFor={`${base}.responseMapping`}>Response mapping (JSON)</FieldLabel>
                  <MappingTester mapping={mapping} />
                </div>
                <Textarea
                  id={`${base}.responseMapping`}
                  rows={5}
                  className="font-mono text-xs"
                  placeholder={'{\n  "items": "$.results[*]",\n  "provider_business_id": "$.id",\n  "name": "$.name"\n}'}
                  aria-invalid={Boolean(errors?.responseMapping)}
                  {...register(`${base}.responseMapping`)}
                />
                <FieldDescription>
                  Paths like <code>$.results[*]</code> map the provider&apos;s fields onto ours. Unmapped fields are left
                  empty; nothing is guessed.
                </FieldDescription>
                <FieldError errors={[errors?.responseMapping]} />
              </Field>
              <Field data-invalid={Boolean(errors?.requestParams)}>
                <FieldLabel htmlFor={`${base}.requestParams`}>Request parameters (JSON)</FieldLabel>
                <Textarea
                  id={`${base}.requestParams`}
                  rows={3}
                  className="font-mono text-xs"
                  placeholder={'{\n  "types.cafes": "cafe,coffee_shop"\n}'}
                  aria-invalid={Boolean(errors?.requestParams)}
                  {...register(`${base}.requestParams`)}
                />
                <FieldDescription>
                  Optional. Overrides such as <code>types.&lt;industry&gt;</code> or <code>query.&lt;industry&gt;</code>; built-in
                  defaults apply where none is set. Never put a key or token here.
                </FieldDescription>
                <FieldError errors={[errors?.requestParams]} />
              </Field>
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function ProviderForm({
  organisationId,
  provider,
  capabilities,
  mockDefaults,
  allowedHosts,
}: {
  organisationId: string;
  provider: ProviderConfigRow | null;
  capabilities: CapabilityRow[];
  mockDefaults: MockSettings;
  allowedHosts: string[];
}) {
  const router = useRouter();
  const form = useForm<ProviderInput>({
    resolver: zodResolver(providerFormSchema),
    defaultValues: defaults(organisationId, provider, capabilities, mockDefaults),
  });
  const { register, control } = form;
  const errors = form.formState.errors;
  const [kind, currency, authType] = useWatch({ control, name: ["kind", "currency", "authType"] });
  const isHttp = kind === "http";
  const editing = provider !== null;

  const submit = form.handleSubmit(async (values) => {
    const result = await saveProviderConfig(values);
    if (result.ok) {
      toast.success(editing ? "Provider saved." : "Provider created as a draft.");
      router.push(`/admin/integrations/${result.data}`);
      router.refresh();
      return;
    }
    for (const [key, messages] of Object.entries(result.fieldErrors ?? {})) {
      form.setError(key as FieldPath<ProviderInput>, { message: messages[0] });
    }
    form.setError("root", { message: result.error });
  });

  return (
    <form onSubmit={submit} className="space-y-6">
      {errors.root ? (
        <Alert variant="destructive">
          <AlertTitle>Not saved</AlertTitle>
          <AlertDescription>{errors.root.message}</AlertDescription>
        </Alert>
      ) : null}
      {editing && isHttp && provider.status !== "draft" ? (
        <Alert>
          <AlertTitle>Changes may need re-approval</AlertTitle>
          <AlertDescription>
            Changing the address, authentication or capabilities of an approved HTTP provider returns it to draft until it
            is approved again.
          </AlertDescription>
        </Alert>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>Provider</CardTitle>
          <CardDescription>
            Simulated providers generate labelled synthetic data and never make network calls. HTTP providers stay
            simulated until live mode is approved and enabled for the deployment.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <FieldGroup>
            <div className="grid gap-5 md:grid-cols-3">
              <Field data-invalid={Boolean(errors.kind)}>
                <FieldLabel htmlFor="kind">Type</FieldLabel>
                <Controller
                  control={control}
                  name="kind"
                  render={({ field }) => (
                    <Select value={field.value} onValueChange={field.onChange} disabled={editing}>
                      <SelectTrigger id="kind">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="http">HTTP API</SelectItem>
                        <SelectItem value="mock">Simulated (synthetic data)</SelectItem>
                      </SelectContent>
                    </Select>
                  )}
                />
                {editing ? <FieldDescription>The type cannot be changed.</FieldDescription> : null}
              </Field>
              <TextField
                name="key"
                label="Key"
                register={register}
                error={errors.key}
                readOnly={editing}
                description={editing ? "The key cannot be changed." : "Lowercase, used in identifiers and logs."}
              />
              <TextField name="name" label="Name" register={register} error={errors.name} />
              <TextField
                name="priority"
                label="Priority"
                inputMode="numeric"
                register={register}
                error={errors.priority}
                description="Lower numbers are tried first."
              />
            </div>
            <Field data-invalid={Boolean(errors.notes)}>
              <FieldLabel htmlFor="notes">Notes (optional)</FieldLabel>
              <Textarea id="notes" rows={2} {...register("notes")} />
              <FieldDescription>Licence terms, account owner, contract reference. Do not paste credentials here.</FieldDescription>
              <FieldError errors={[errors.notes]} />
            </Field>
          </FieldGroup>
        </CardContent>
      </Card>

      {isHttp ? (
        <Card>
          <CardHeader>
            <CardTitle>Connection</CardTitle>
            <CardDescription>
              The host must be on the approved destinations list ({allowedHosts.length ? allowedHosts.join(", ") : "empty"}
              ), which only an owner can change. The credential is set separately and never shown again.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="grid gap-5 md:grid-cols-2">
              <TextField name="baseUrl" label="Base URL" register={register} error={errors.baseUrl} placeholder="https://api.provider.com/v1" />
              <TextField
                name="timeoutMs"
                label="Timeout (ms)"
                inputMode="numeric"
                register={register}
                error={errors.timeoutMs}
                description="At most 25,000 ms, so a call always finishes inside one worker run."
              />
              <Field>
                <FieldLabel htmlFor="authType">Authentication</FieldLabel>
                <Controller
                  control={control}
                  name="authType"
                  render={({ field }) => (
                    <Select value={field.value} onValueChange={field.onChange}>
                      <SelectTrigger id="authType">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {AUTH_TYPES.map((t) => (
                          <SelectItem key={t} value={t}>
                            {AUTH_LABELS[t]}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                />
              </Field>
              {authType === "api_key_header" || authType === "api_key_query" ? (
                <TextField
                  name="authParamName"
                  label={authType === "api_key_header" ? "Header name" : "Query parameter name"}
                  register={register}
                  error={errors.authParamName}
                  placeholder={authType === "api_key_header" ? "X-Api-Key" : "key"}
                />
              ) : null}
            </div>
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardHeader>
            <CardTitle>Simulation</CardTitle>
            <CardDescription>
              Deterministic synthetic businesses for testing. Failure, rate-limit and duplicate rates exercise retries,
              failover and the duplicate queue. Rates are between 0 and 1.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <FieldGroup>
              <div className="grid gap-5 md:grid-cols-4">
                <TextField name="mock.seed" label="Seed" inputMode="numeric" register={register} error={errors.mock?.seed} />
                <TextField
                  name="mock.businessesPerSegment"
                  label="Businesses per segment"
                  inputMode="numeric"
                  register={register}
                  error={errors.mock?.businessesPerSegment}
                />
                <TextField name="mock.latencyMs" label="Latency (ms)" inputMode="numeric" register={register} error={errors.mock?.latencyMs} />
                <TextField name="mock.failureRate" label="Failure rate" inputMode="decimal" register={register} error={errors.mock?.failureRate} />
                <TextField
                  name="mock.rateLimitRate"
                  label="Rate-limit rate"
                  inputMode="decimal"
                  register={register}
                  error={errors.mock?.rateLimitRate}
                />
                <TextField
                  name="mock.duplicateRate"
                  label="Duplicate rate"
                  inputMode="decimal"
                  register={register}
                  error={errors.mock?.duplicateRate}
                />
                <TextField
                  name="mock.missingReviewRate"
                  label="Review not returned rate"
                  inputMode="decimal"
                  register={register}
                  error={errors.mock?.missingReviewRate}
                />
              </div>
              <Field orientation="horizontal">
                <Controller
                  control={control}
                  name="mock.downtime"
                  render={({ field }) => <Switch id="mock.downtime" checked={field.value} onCheckedChange={field.onChange} />}
                />
                <FieldLabel htmlFor="mock.downtime" className="font-normal">
                  Simulate an outage (every call fails as unavailable)
                </FieldLabel>
              </Field>
            </FieldGroup>
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle>Limits and costs</CardTitle>
          <CardDescription>
            Checked before every call. At a limit the provider is skipped (or a run pauses); limits are never raised
            automatically.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <FieldGroup>
            <div className="grid gap-5 md:grid-cols-3">
              <TextField
                name="rateLimitPerMinute"
                label="Requests per minute"
                inputMode="numeric"
                register={register}
                error={errors.rateLimitPerMinute}
              />
              <TextField
                name="rateLimitPerDay"
                label="Requests per day"
                inputMode="numeric"
                register={register}
                error={errors.rateLimitPerDay}
              />
              <TextField
                name="maxConcurrency"
                label="Concurrent requests"
                inputMode="numeric"
                register={register}
                error={errors.maxConcurrency}
              />
              <TextField name="dailyLimitAud" label="Daily spending limit (AUD)" inputMode="decimal" register={register} error={errors.dailyLimitAud} />
              <TextField
                name="monthlyLimitAud"
                label="Monthly spending limit (AUD)"
                inputMode="decimal"
                register={register}
                error={errors.monthlyLimitAud}
              />
              <div className="grid grid-cols-2 gap-3">
                <TextField name="currency" label="Billing currency" register={register} error={errors.currency} maxLength={3} />
                {currency.toUpperCase() !== "AUD" ? (
                  <TextField
                    name="fxRateToAud"
                    label="AUD per unit"
                    inputMode="decimal"
                    register={register}
                    error={errors.fxRateToAud}
                  />
                ) : null}
              </div>
            </div>
            <Field orientation="horizontal">
              <Controller
                control={control}
                name="storePlaceIds"
                render={({ field }) => <Switch id="storePlaceIds" checked={field.value} onCheckedChange={field.onChange} />}
              />
              <FieldLabel htmlFor="storePlaceIds" className="font-normal">
                The provider&apos;s terms permit storing place IDs indefinitely
              </FieldLabel>
            </Field>
          </FieldGroup>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Capabilities</CardTitle>
          <CardDescription>
            Enable only what the provider offers and its licence allows. A provider needs at least one enabled capability
            with allowed data uses before it can be approved.
          </CardDescription>
        </CardHeader>
        <CardContent className="divide-y p-0">
          {CAPABILITIES.map((capability, index) => (
            <CapabilityEditor
              key={capability}
              index={index}
              control={control}
              register={register}
              isHttp={isHttp}
              errors={errors.capabilities?.[index] as Partial<Record<keyof CapabilityInput, { message?: string }>> | undefined}
            />
          ))}
        </CardContent>
      </Card>

      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" onClick={() => router.back()}>
          Cancel
        </Button>
        <Button type="submit" disabled={form.formState.isSubmitting}>
          {form.formState.isSubmitting ? "Saving…" : editing ? "Save provider" : "Create provider"}
        </Button>
      </div>
    </form>
  );
}
