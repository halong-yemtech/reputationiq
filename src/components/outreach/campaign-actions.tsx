"use client";

import {
  BadgeCheckIcon,
  BanIcon,
  PauseIcon,
  PlayIcon,
  RotateCcwIcon,
  SendIcon,
  Undo2Icon,
  XIcon,
  type LucideIcon,
} from "lucide-react";
import { useTransition } from "react";
import { toast } from "sonner";
import { ReasonDialog } from "@/components/common/reason-dialog";
import { Button } from "@/components/ui/button";
import type { EmailCampaignRow } from "@/lib/data/queries";
import { resolveEmailMessage, setEmailCampaignStatus } from "@/server/actions/email";

type Action = "submit" | "approve" | "reject" | "activate" | "pause" | "resume" | "cancel";

const MESSAGES: Record<Action, string> = {
  submit: "Submitted for approval.",
  approve: "Approved. It can now be activated.",
  reject: "Sent back to draft.",
  activate: "Activated. Eligible messages send within the approved rules.",
  pause: "Paused.",
  resume: "Resumed.",
  cancel: "Cancelled. Active sequences stopped.",
};

export function CampaignActions({
  campaign,
  canManage,
  canApprove,
}: {
  campaign: Pick<EmailCampaignRow, "id" | "status" | "approval_hash">;
  canManage: boolean;
  canApprove: boolean;
}) {
  const [pending, start] = useTransition();
  const run = (action: Action, reason?: string) =>
    setEmailCampaignStatus({ campaignId: campaign.id, action, reason }).then((r) => {
      if (r.ok) toast.success(MESSAGES[action]);
      return r;
    });
  const quick = (action: Action, label: string, Icon: LucideIcon, variant: "default" | "outline" = "default") => (
    <Button
      variant={variant}
      disabled={pending} loading={pending}
      onClick={() =>
        start(async () => {
          const r = await run(action);
          if (!r.ok) toast.error(r.error);
        })
      }
    >
      <Icon /> {label}
    </Button>
  );
  const s = campaign.status;
  return (
    <div className="flex flex-wrap gap-2">
      {canManage && s === "draft" ? quick("submit", "Submit for approval", SendIcon) : null}
      {canApprove && s === "pending_approval" ? (
        <>
          {quick("approve", "Approve", BadgeCheckIcon)}
          <ReasonDialog
            trigger={
              <Button variant="outline">
                <Undo2Icon /> Send back
              </Button>
            }
            title="Send the campaign back to draft"
            description="Explain what needs to change."
            confirmLabel="Send back"
            required
            onConfirm={(reason) => run("reject", reason)}
          />
        </>
      ) : null}
      {canManage && s === "approved" ? quick("activate", "Activate", PlayIcon) : null}
      {canManage && s === "active" ? (
        <ReasonDialog
          trigger={
            <Button variant="outline">
              <PauseIcon /> Pause
            </Button>
          }
          title="Pause the campaign"
          description="Queued messages wait. Resuming needs the approval to still match the campaign."
          confirmLabel="Pause"
          required
          onConfirm={(reason) => run("pause", reason)}
        />
      ) : null}
      {canManage && s === "paused" ? quick("resume", "Resume", PlayIcon) : null}
      {canManage && !["completed", "cancelled"].includes(s) ? (
        <ReasonDialog
          trigger={
            <Button variant="ghost">
              <BanIcon /> Cancel campaign
            </Button>
          }
          title="Cancel the campaign"
          description="Every active sequence stops and queued messages are cancelled. This cannot be undone."
          confirmLabel="Cancel campaign"
          required
          destructive
          onConfirm={(reason) => run("cancel", reason)}
        />
      ) : null}
    </div>
  );
}

export function MessageActions({ messageId, status }: { messageId: string; status: string }) {
  if (!["blocked", "failed", "queued"].includes(status)) return null;
  return (
    <div className="flex justify-end gap-1">
      {status !== "queued" ? (
        <ReasonDialog
          trigger={
            <Button size="sm" variant="outline">
              <RotateCcwIcon /> Retry
            </Button>
          }
          title="Retry this email"
          description="Fix the cause first (for example the missing variable or the unsubscribe configuration). The pre-send gate runs again."
          confirmLabel="Retry"
          required
          onConfirm={async (reason) => {
            const r = await resolveEmailMessage({ messageId, action: "retry", reason });
            if (r.ok) toast.success("Queued again.");
            return r;
          }}
        />
      ) : null}
      <ReasonDialog
        trigger={
          <Button size="sm" variant="ghost">
            <XIcon /> Cancel
          </Button>
        }
        title="Cancel this email"
        description="It will not be sent."
        confirmLabel="Cancel email"
        required
        destructive
        onConfirm={async (reason) => {
          const r = await resolveEmailMessage({ messageId, action: "cancel", reason });
          if (r.ok) toast.success("Cancelled.");
          return r;
        }}
      />
    </div>
  );
}
