"use client";

import { BanIcon, CheckIcon, RotateCcwIcon, SaveIcon, ThumbsDownIcon, ThumbsUpIcon, XIcon } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { ReasonDialog } from "@/components/common/reason-dialog";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { ORDER_SITE_URL_PATTERN } from "@/lib/validation/schemas";
import { closeReviewOrder, decideOrderItem, setOrderPage } from "@/server/actions/orders";

/** Accept, decline or undo one review of an open order. Accepting needs a person's verification first. */
export function OrderItemActions({
  itemId,
  decision,
  acceptable,
}: {
  itemId: string;
  decision: "pending" | "accepted" | "declined";
  acceptable: boolean;
}) {
  const [pending, start] = useTransition();
  const run = (next: "accepted" | "pending") =>
    start(async () => {
      const r = await decideOrderItem({ itemId, decision: next });
      if (r.ok) toast.success(next === "accepted" ? "Review accepted." : "Decision undone.");
      else toast.error(r.error);
    });

  if (decision !== "pending") {
    return (
      <Button size="sm" variant="ghost" disabled={pending} onClick={() => run("pending")}>
        <RotateCcwIcon /> Undo
      </Button>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        size="sm"
        disabled={pending || !acceptable}
        title={acceptable ? undefined : "Verify the review first: only a review a person confirmed as a potential policy breach can be accepted."}
        onClick={() => run("accepted")}
      >
        <ThumbsUpIcon /> Accept
      </Button>
      <ReasonDialog
        trigger={
          <Button size="sm" variant="outline" disabled={pending}>
            <ThumbsDownIcon /> Decline
          </Button>
        }
        title="Decline this review"
        description="The client is told which reviews we will not dispute and why. A genuine complaint, however negative, is never disputed."
        confirmLabel="Decline"
        reasonLabel="Why"
        reasonHint="For example: a genuine customer experience, no policy breach."
        required
        minLength={3}
        maxLength={500}
        onConfirm={(reason) =>
          decideOrderItem({ itemId, decision: "declined", reason }).then((r) => {
            if (r.ok) toast.success("Review declined.");
            return r;
          })
        }
      />
    </div>
  );
}

/** Accept (every review decided, at least one accepted), decline or cancel an open order. */
export function CloseOrderActions({ orderId, canAccept, acceptHint }: { orderId: string; canAccept: boolean; acceptHint: string }) {
  const close = (action: "accept" | "decline" | "cancel", message: string) => (reason: string | undefined) =>
    closeReviewOrder({ orderId, action, reason }).then((r) => {
      if (r.ok) toast.success(message);
      return r;
    });
  return (
    <div className="flex flex-wrap items-center gap-2">
      <ReasonDialog
        trigger={
          <Button disabled={!canAccept} title={canAccept ? undefined : acceptHint}>
            <CheckIcon /> Accept order
          </Button>
        }
        title="Accept this order"
        description="The accepted reviews go ahead. Next, confirm the client's authority and send the agreement from the negotiation, as for any client."
        confirmLabel="Accept order"
        reasonLabel="Note (optional)"
        required={false}
        minLength={10}
        maxLength={1000}
        onConfirm={close("accept", "Order accepted.")}
      />
      <ReasonDialog
        trigger={
          <Button variant="outline">
            <XIcon /> Decline order
          </Button>
        }
        title="Decline this order"
        description="Reviews not yet decided are declined too. Tell the client why."
        confirmLabel="Decline order"
        reasonLabel="Why"
        required
        minLength={10}
        maxLength={1000}
        destructive
        onConfirm={close("decline", "Order declined.")}
      />
      <ReasonDialog
        trigger={
          <Button variant="ghost">
            <BanIcon /> Cancel
          </Button>
        }
        title="Cancel this order"
        description="For spam, a duplicate, or an order the client withdrew. Nothing is sent."
        confirmLabel="Cancel order"
        reasonLabel="Why"
        required
        minLength={10}
        maxLength={1000}
        destructive
        onConfirm={close("cancel", "Order cancelled.")}
      />
    </div>
  );
}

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
