"use client";

import { ArchiveIcon, HandIcon, PlayIcon, RotateCcwIcon, SendIcon, type LucideIcon } from "lucide-react";
import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { ReasonDialog } from "@/components/common/reason-dialog";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { sendConversationReply, updateConversation } from "@/server/actions/inbox";

export function ConversationActions({
  conversationId,
  status,
  automationPaused,
  unread,
  canReply,
  canResume,
}: {
  conversationId: string;
  status: "open" | "needs_attention" | "closed";
  automationPaused: boolean;
  unread: number;
  canReply: boolean;
  canResume: boolean;
}) {
  const [pending, start] = useTransition();
  const act = (action: "mark_read" | "take_over" | "resume" | "close" | "reopen", reason?: string) =>
    updateConversation({ conversationId, action, reason });

  // Opening the thread marks it read.
  useEffect(() => {
    if (unread > 0) void act("mark_read");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId]);

  const quick = (action: "close" | "reopen", label: string, Icon: LucideIcon) => (
    <Button
      variant="outline"
      disabled={pending} loading={pending}
      onClick={() =>
        start(async () => {
          const r = await act(action);
          if (!r.ok) toast.error(r.error);
        })
      }
    >
      <Icon /> {label}
    </Button>
  );

  return (
    <div className="flex flex-wrap gap-2">
      {canReply && !automationPaused ? (
        <ReasonDialog
          trigger={
            <Button variant="outline">
              <HandIcon /> Take over
            </Button>
          }
          title="Take over this conversation"
          description="Automated follow-ups and (from Phase 5) AI replies stop for this conversation until someone resumes automation."
          confirmLabel="Take over"
          required={false}
          onConfirm={async (reason) => {
            const r = await act("take_over", reason);
            if (r.ok) toast.success("Taken over. Automation is paused for this conversation.");
            return r;
          }}
        />
      ) : null}
      {canResume && automationPaused ? (
        <ReasonDialog
          trigger={
            <Button variant="outline">
              <PlayIcon /> Resume automation
            </Button>
          }
          title="Resume automation"
          description="Held follow-ups may send again if the recipient is still eligible."
          confirmLabel="Resume"
          required
          onConfirm={async (reason) => {
            const r = await act("resume", reason);
            if (r.ok) toast.success("Automation resumed.");
            return r;
          }}
        />
      ) : null}
      {canReply && status !== "closed" ? quick("close", "Close", ArchiveIcon) : null}
      {canReply && status === "closed" ? quick("reopen", "Reopen", RotateCcwIcon) : null}
    </div>
  );
}

export function ReplyForm({ conversationId, disabledReason }: { conversationId: string; disabledReason: string | null }) {
  const [body, setBody] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    start(async () => {
      setError(null);
      const r = await sendConversationReply({ conversationId, body });
      if (r.ok) {
        setBody("");
        toast.success("Reply queued. You now own this conversation; automation is paused.");
      } else setError(r.fieldErrors?.body?.[0] ?? r.error);
    });
  };
  return (
    <form onSubmit={submit} className="space-y-2">
      <Field data-invalid={Boolean(error)}>
        <FieldLabel htmlFor="reply-body">Reply</FieldLabel>
        <Textarea
          id="reply-body"
          rows={6}
          maxLength={20000}
          value={body}
          disabled={Boolean(disabledReason)}
          onChange={(e) => setBody(e.target.value)}
        />
        <FieldDescription>
          {disabledReason ??
            "Plain text, written by you. The sender identification and unsubscribe footer are added. Never quote prices, terms or bank details here."}
        </FieldDescription>
        <FieldError>{error}</FieldError>
      </Field>
      <Button type="submit" disabled={pending || Boolean(disabledReason) || body.trim() === ""} loading={pending}>
        <SendIcon /> {pending ? "Queuing…" : "Send reply"}
      </Button>
    </form>
  );
}
