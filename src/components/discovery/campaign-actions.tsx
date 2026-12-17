"use client";

import { ArchiveIcon, CircleAlertIcon, PauseIcon, PencilIcon, PlayIcon, RocketIcon } from "lucide-react";
import Link from "next/link";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { ReasonDialog } from "@/components/common/reason-dialog";
import { Alert, AlertDescription } from "@/components/ui/alert";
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
import { Field, FieldContent, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import type { CampaignRow } from "@/lib/data/queries";
import { formatAudMicros } from "@/lib/money";
import { discoveryCampaignMachine, nextStates } from "@/lib/state-machines/definitions";
import { setCampaignStatus, startDiscoveryRun } from "@/server/actions/discovery";

function RunNowDialog({ campaign, disabledReason }: { campaign: CampaignRow; disabledReason: string | null }) {
  const [open, setOpen] = useState(false);
  const [ignoreFreshness, setIgnoreFreshness] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const start = () =>
    startTransition(async () => {
      const result = await startDiscoveryRun({ campaignId: campaign.id, ignoreFreshness });
      if (result.ok) {
        toast.success("Run queued. The worker processes it page by page.");
        setOpen(false);
      } else setError(result.error);
    });
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) {
          setError(null);
          setIgnoreFreshness(false);
        }
      }}
    >
      <DialogTrigger asChild>
        <Button disabled={disabledReason !== null} title={disabledReason ?? undefined}>
          <RocketIcon /> Run now
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Run “{campaign.name}” now</DialogTitle>
          <DialogDescription>
            Queues a run with a budget of {formatAudMicros(campaign.run_budget_micros)}. It pauses when the budget is
            reached and never raises it automatically.
          </DialogDescription>
        </DialogHeader>
        <Field orientation="horizontal">
          <Checkbox
            id="ignore-freshness"
            checked={ignoreFreshness}
            onCheckedChange={(v) => setIgnoreFreshness(v === true)}
          />
          <FieldContent>
            <FieldLabel htmlFor="ignore-freshness">Sweep again even if the last results are still fresh</FieldLabel>
            <FieldDescription>
              Each provider sets how long results stay fresh. Re-sweeping early costs money for data you already have.
            </FieldDescription>
          </FieldContent>
        </Field>
        {error ? (
          <Alert variant="destructive">
            <CircleAlertIcon />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button onClick={start} disabled={pending} loading={pending}>
            {pending ? <Spinner className="text-current" /> : <RocketIcon />}
            {pending ? "Queuing…" : "Start run"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const LABELS = { active: "Activate", paused: "Pause", archived: "Archive" } as const;
const ICONS = { active: PlayIcon, paused: PauseIcon, archived: ArchiveIcon } as const;

/** Campaign status changes, edit and run-now (discovery.manage). */
export function CampaignActions({ campaign, hasActiveRun }: { campaign: CampaignRow; hasActiveRun: boolean }) {
  const targets = nextStates(discoveryCampaignMachine, campaign.status).filter(
    (s): s is keyof typeof LABELS => s in LABELS,
  );
  const change = (status: keyof typeof LABELS) => async (reason: string | undefined) => {
    const result = await setCampaignStatus({ campaignId: campaign.id, status, reason });
    if (result.ok) toast.success(`Campaign ${status === "active" ? "activated" : status}.`);
    return result;
  };
  const disabledReason =
    campaign.status !== "active" ? "Activate the campaign first." : hasActiveRun ? "A run is already in progress." : null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {campaign.status !== "archived" ? (
        <Button variant="outline" asChild>
          <Link href={`/discovery/${campaign.id}/edit`}>
            <PencilIcon /> Edit
          </Link>
        </Button>
      ) : null}
      {targets.map((status) => {
        const Icon = ICONS[status];
        return (
          <ReasonDialog
            key={status}
            trigger={
              <Button variant={status === "archived" ? "destructive" : "outline"}>
                <Icon /> {LABELS[status]}
              </Button>
            }
            title={`${LABELS[status]} “${campaign.name}”`}
            description={
              status === "active"
                ? campaign.schedule_mode === "on_demand"
                  ? "The campaign can then be run on demand."
                  : "Scheduled runs start at the next interval. Each run stays within its budget."
                : status === "paused"
                  ? "Scheduled runs stop. A run in progress continues until you pause it."
                  : "Archived campaigns cannot run again. Businesses already found are kept."
            }
            confirmLabel={LABELS[status]}
            required={status === "archived"}
            destructive={status === "archived"}
            onConfirm={change(status)}
          />
        );
      })}
      {campaign.status !== "archived" ? <RunNowDialog campaign={campaign} disabledReason={disabledReason} /> : null}
    </div>
  );
}
