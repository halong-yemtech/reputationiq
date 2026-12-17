"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { CheckIcon, MapPinnedIcon } from "lucide-react";
import { useState, useTransition } from "react";
import { Controller, useForm } from "react-hook-form";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { AU_STATES, INDUSTRIES } from "@/lib/discovery/reference";
import { PLACE_LINK_BULK_MAX, requestPlaceLinksSchema, type RequestPlaceLinksValues } from "@/lib/validation/schemas";
import { requestPlaceLinks, resolvePlaceLink } from "@/server/actions/data-sources";

const ANY = "any";

/** Queue Google place-ID lookups for many businesses (businesses.manage). */
export function PlaceLinkDialog({ organisationId, simulation }: { organisationId: string; simulation: boolean }) {
  const [open, setOpen] = useState(false);
  const form = useForm<RequestPlaceLinksValues>({
    resolver: zodResolver(requestPlaceLinksSchema),
    defaultValues: {
      organisationId,
      state: "WA",
      industryKey: undefined,
      postcodeFrom: "6000",
      postcodeTo: "6199",
      synthetic: simulation,
      retryUnmatched: false,
      limit: 100,
    },
  });
  const errors = form.formState.errors;
  const submit = form.handleSubmit(async (values) => {
    const result = await requestPlaceLinks(values);
    if (!result.ok) {
      form.setError("limit", { message: result.fieldErrors?.limit?.[0] ?? result.error });
      return;
    }
    const r = result.data;
    toast.success(
      `Queued ${r.queued} of ${r.considered} businesses with ${r.provider_key}. ${r.already_queued} already queued, ${r.already_linked} already linked.`,
    );
    setOpen(false);
    form.reset();
  });
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) form.reset();
      }}
    >
      <DialogTrigger asChild>
        <Button>
          <MapPinnedIcon /> Link businesses to Google
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Find Google place IDs</DialogTitle>
            <DialogDescription>
              Each business is one background job: an ID-only text search by its own name and address, then an address check of
              the best candidates. Only the place ID is kept; unclear matches wait for a person.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field>
              <FieldLabel htmlFor="link-state">State</FieldLabel>
              <Controller
                control={form.control}
                name="state"
                render={({ field }) => (
                  <Select value={field.value ?? ANY} onValueChange={(v) => field.onChange(v === ANY ? undefined : v)}>
                    <SelectTrigger id="link-state" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={ANY}>All states</SelectItem>
                      {AU_STATES.map((s) => (
                        <SelectItem key={s.code} value={s.code}>
                          {s.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="link-industry">Industry</FieldLabel>
              <Controller
                control={form.control}
                name="industryKey"
                render={({ field }) => (
                  <Select value={field.value ?? ANY} onValueChange={(v) => field.onChange(v === ANY ? undefined : v)}>
                    <SelectTrigger id="link-industry" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={ANY}>All industries</SelectItem>
                      {INDUSTRIES.map((i) => (
                        <SelectItem key={i.key} value={i.key}>
                          {i.name}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              />
            </Field>
            <Field data-invalid={Boolean(errors.postcodeFrom)}>
              <FieldLabel htmlFor="link-from">Postcode from</FieldLabel>
              <Input id="link-from" inputMode="numeric" {...form.register("postcodeFrom")} />
              <FieldError errors={[errors.postcodeFrom]} />
            </Field>
            <Field data-invalid={Boolean(errors.postcodeTo)}>
              <FieldLabel htmlFor="link-to">Postcode to</FieldLabel>
              <Input id="link-to" inputMode="numeric" {...form.register("postcodeTo")} />
              <FieldError errors={[errors.postcodeTo]} />
            </Field>
            <Field data-invalid={Boolean(errors.limit)} className="sm:col-span-2">
              <FieldLabel htmlFor="link-limit">Businesses (up to {PLACE_LINK_BULK_MAX})</FieldLabel>
              <Input id="link-limit" inputMode="numeric" {...form.register("limit")} />
              <FieldError errors={[errors.limit]} />
            </Field>
          </div>
          <Field orientation="horizontal">
            <Controller
              control={form.control}
              name="synthetic"
              render={({ field }) => <Checkbox id="link-synthetic" checked={field.value} onCheckedChange={(v) => field.onChange(v === true)} />}
            />
            <FieldLabel htmlFor="link-synthetic">Test businesses (synthetic), with the test provider</FieldLabel>
          </Field>
          <Field orientation="horizontal">
            <Controller
              control={form.control}
              name="retryUnmatched"
              render={({ field }) => <Checkbox id="link-retry" checked={field.value} onCheckedChange={(v) => field.onChange(v === true)} />}
            />
            <FieldLabel htmlFor="link-retry">Also retry businesses with no match or a failed lookup</FieldLabel>
          </Field>
          <FieldDescription>
            Real businesses are linked only by an approved live provider; test businesses only by the test provider, so invented IDs
            never attach to real records. Google&apos;s ID-only search is free; each address check counts against the monthly free
            allowance.
          </FieldDescription>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={form.formState.isSubmitting}>
              {form.formState.isSubmitting ? "Queuing…" : "Queue lookups"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Confirm an uncertain match from a list (rejecting needs a reason, on the business page). */
export function ConfirmPlaceButton({ businessId }: { businessId: string }) {
  const [pending, startTransition] = useTransition();
  return (
    <Button
      size="sm"
      variant="outline"
      disabled={pending} loading={pending}
      onClick={() =>
        startTransition(async () => {
          const res = await resolvePlaceLink({ businessId, decision: "confirm" });
          if (res.ok) toast.success("Match confirmed.");
          else toast.error(res.error);
        })
      }
    >
      <CheckIcon /> Confirm
    </Button>
  );
}
