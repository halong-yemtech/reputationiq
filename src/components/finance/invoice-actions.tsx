"use client";

import {
  BanIcon,
  CircleCheckIcon,
  CircleXIcon,
  FilePlusIcon,
  HandshakeIcon,
  MessageSquareWarningIcon,
  PauseIcon,
  PlayIcon,
  SendIcon,
  Undo2Icon,
  type LucideIcon,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { ReasonDialog } from "@/components/common/reason-dialog";
import { Button } from "@/components/ui/button";
import type { InvoiceStatus } from "@/lib/state-machines/definitions";
import type { INVOICE_ACTIONS } from "@/lib/validation/schemas";
import { cn } from "@/lib/utils";
import { createOrderInvoice, updateInvoice } from "@/server/actions/finance";

type InvoiceAction = (typeof INVOICE_ACTIONS)[number];

const ACTION_ICONS: Partial<Record<InvoiceAction, LucideIcon>> = {
  issue: SendIcon,
  send: SendIcon,
  dispute: MessageSquareWarningIcon,
  pause_reminders: PauseIcon,
  resume_reminders: PlayIcon,
  record_arrangement: HandshakeIcon,
  clear_arrangement: Undo2Icon,
  resolve_dispute: CircleCheckIcon,
  cancel: CircleXIcon,
  write_off: BanIcon,
};

interface ActionSpec {
  action: InvoiceAction;
  label: string;
  title: string;
  description: string;
  success: string;
  reason: boolean;
  destructive?: boolean;
  primary?: boolean;
}

const UNPAID: InvoiceStatus[] = ["issued", "sent", "partially_paid", "overdue"];

/** Which actions make sense for an invoice; the database decides whether each is allowed. */
function actionsFor(status: InvoiceStatus, remindersPaused: boolean, hasArrangement: boolean, perms: InvoicePermissions): ActionSpec[] {
  const out: ActionSpec[] = [];
  if (perms.manage && status === "draft") {
    out.push({
      action: "issue",
      label: "Issue and send",
      title: "Issue this invoice",
      description:
        "Issuing numbers the invoice, freezes the active bank details onto it and emails it to the client from an approved template. An issued invoice cannot be edited; cancel and reissue instead.",
      success: "Invoice issued. It is marked sent once the email goes out.",
      reason: false,
      primary: true,
    });
  }
  if (perms.manage && UNPAID.includes(status)) {
    out.push({
      action: "send",
      label: "Resend",
      title: "Send this invoice again",
      description: "Queues the payment request email again in the client's conversation.",
      success: "Invoice queued to send.",
      reason: false,
    });
    out.push({
      action: "dispute",
      label: "Mark disputed",
      title: "Mark this invoice disputed",
      description: "Reminders stop while the dispute is open. Record what the client disputes.",
      success: "Invoice marked disputed.",
      reason: true,
    });
    out.push(
      remindersPaused
        ? { action: "resume_reminders", label: "Resume reminders", title: "Resume reminders", description: "Reminders follow the schedule again.", success: "Reminders resumed.", reason: false }
        : { action: "pause_reminders", label: "Pause reminders", title: "Pause reminders", description: "No reminders are sent until you resume them.", success: "Reminders paused.", reason: true },
    );
    out.push(
      hasArrangement
        ? { action: "clear_arrangement", label: "Clear arrangement", title: "Clear the payment arrangement", description: "Reminders follow the schedule again.", success: "Arrangement cleared.", reason: false }
        : {
            action: "record_arrangement",
            label: "Record arrangement",
            title: "Record a payment arrangement",
            description: "Describe what was agreed (amounts and dates). Reminders pause while the arrangement stands.",
            success: "Arrangement recorded.",
            reason: true,
          },
    );
  }
  if (perms.manage && status === "disputed") {
    out.push({
      action: "resolve_dispute",
      label: "Resolve dispute",
      title: "Resolve the dispute",
      description: "The invoice returns to its payment state and reminders resume. Record the outcome.",
      success: "Dispute resolved.",
      reason: true,
    });
  }
  if (perms.cancel && (status === "draft" || status === "issued" || status === "disputed")) {
    out.push({
      action: "cancel",
      label: "Cancel invoice",
      title: "Cancel this invoice",
      description:
        "Only an invoice with no payments can be cancelled; a sent invoice is marked disputed first. Its outcomes are released so a corrected invoice can be raised.",
      success: "Invoice cancelled.",
      reason: true,
      destructive: true,
    });
  }
  if (perms.writeOff && (status === "overdue" || status === "disputed")) {
    out.push({
      action: "write_off",
      label: "Write off",
      title: "Write off the balance",
      description: "Records the outstanding balance as not collectable. This cannot be undone.",
      success: "Invoice written off.",
      reason: true,
      destructive: true,
    });
  }
  return out;
}

export interface InvoicePermissions {
  manage: boolean;
  cancel: boolean;
  writeOff: boolean;
}

export function InvoiceActions({
  invoiceId,
  status,
  remindersPaused,
  hasArrangement,
  permissions,
  className,
}: {
  invoiceId: string;
  status: InvoiceStatus;
  remindersPaused: boolean;
  hasArrangement: boolean;
  permissions: InvoicePermissions;
  className?: string;
}) {
  const specs = actionsFor(status, remindersPaused, hasArrangement, permissions);
  if (specs.length === 0) return null;
  return (
    <div className={cn("flex flex-wrap gap-2", className)}>
      {specs.map((s) => {
        const Icon = ACTION_ICONS[s.action];
        return (
          <ReasonDialog
            key={s.action}
            trigger={
              <Button variant={s.primary ? "default" : s.destructive ? "destructive" : "outline"} size="sm">
                {Icon ? <Icon /> : null}
                {s.label}
              </Button>
            }
            title={s.title}
            description={s.description}
            confirmLabel={s.label}
            reasonLabel={s.reason ? "Reason" : "Note"}
            required={s.reason}
            minLength={s.reason ? 5 : 0}
            destructive={s.destructive}
            onConfirm={async (reason) => {
              const r = await updateInvoice({ invoiceId, action: s.action, reason });
              if (r.ok) toast.success(s.success);
              return r;
            }}
          />
        );
      })}
    </div>
  );
}

export function CreateInvoiceButton({ orderId }: { orderId: string }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <Button
      variant="outline"
      size="sm"
      disabled={pending}
      onClick={() =>
        start(async () => {
          const r = await createOrderInvoice({ orderId });
          if (r.ok) {
            toast.success(r.data.issued ? "Invoice created and issued for the removed reviews." : "Draft invoice created for the removed reviews.");
            router.push(`/invoices/${r.data.invoice_id}`);
          } else {
            toast.error(r.error);
          }
        })
      }
    >
      <FilePlusIcon /> {pending ? "Creating…" : "Create invoice"}
    </Button>
  );
}
