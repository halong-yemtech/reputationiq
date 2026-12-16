"use client";

import { SaveIcon } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { ReasonDialog } from "@/components/common/reason-dialog";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { ORDER_SITE_URL_PATTERN } from "@/lib/validation/schemas";
import { setOrderPage } from "@/server/actions/orders";

/** Owner only: whether the website's order page takes orders, and the site address {{order_url}} links to. */
export function OrderPageForm({
  organisationId,
  enabled,
  baseUrl,
  isOwner,
}: {
  organisationId: string;
  enabled: boolean;
  baseUrl: string | null;
  isOwner: boolean;
}) {
  const [nextUrl, setNextUrl] = useState(baseUrl ?? "");
  const [nextEnabled, setNextEnabled] = useState(enabled);
  const normalised = nextUrl.trim().toLowerCase().replace(/\/+$/, "");
  const urlValid = normalised === "" || ORDER_SITE_URL_PATTERN.test(normalised);
  const changed = normalised !== (baseUrl ?? "") || nextEnabled !== enabled;
  const invalid = !urlValid || (nextEnabled && normalised === "");
  return (
    <div className="space-y-3">
      <Field className="max-w-md">
        <FieldLabel htmlFor="op-url">Website address</FieldLabel>
        <Input
          id="op-url"
          type="url"
          inputMode="url"
          placeholder="https://www.yourdomain.com.au"
          value={nextUrl}
          onChange={(e) => setNextUrl(e.target.value)}
          disabled={!isOwner}
        />
        <FieldDescription>
          The public website (scheme and host only). <code>{"{{order_url}}"}</code> in a template becomes{" "}
          <code>{normalised || "https://…"}/order/&lt;business&gt;</code>.
        </FieldDescription>
      </Field>
      <Field orientation="horizontal">
        <Switch id="op-enabled" checked={nextEnabled} onCheckedChange={setNextEnabled} disabled={!isOwner} />
        <FieldLabel htmlFor="op-enabled">Take orders on the order page</FieldLabel>
      </Field>
      <FieldDescription>
        Off: the page says it is not available and <code>{"{{order_url}}"}</code> is empty, so a template that requires it is not sent. On: anyone
        with a business&apos;s link sees its 1 to 3 star reviews and the active price, and can order. While the company is in simulation every
        order is a test order.
      </FieldDescription>
      {!urlValid ? <p className="text-xs text-destructive">Enter the website&apos;s address only, such as https://www.example.com.au.</p> : null}
      {urlValid && nextEnabled && normalised === "" ? (
        <p className="text-xs text-destructive">Set the website&apos;s address before turning the order page on.</p>
      ) : null}
      {isOwner ? (
        <ReasonDialog
          trigger={
            <Button disabled={!changed || invalid}>
              <SaveIcon /> Save
            </Button>
          }
          title={nextEnabled ? "Take orders on the website" : "Save the order page"}
          description={
            nextEnabled
              ? `Order links in email open ${normalised}/order/<business>, and orders arrive under Pipeline, Orders.`
              : "The order page takes no orders."
          }
          confirmLabel="Save"
          required
          minLength={10}
          maxLength={1000}
          onConfirm={(reason) =>
            setOrderPage({ organisationId, enabled: nextEnabled, baseUrl: normalised, reason }).then((r) => {
              if (r.ok) toast.success(nextEnabled ? "The order page takes orders." : "Order page saved.");
              return r;
            })
          }
        />
      ) : (
        <p className="text-xs text-foreground-lighter">Only an owner can change this.</p>
      )}
    </div>
  );
}
