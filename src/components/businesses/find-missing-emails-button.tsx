"use client";

import { MailSearchIcon } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { requestEmailLookups } from "@/server/actions/contacts";

const BATCH = 100;

/**
 * Queues website email lookups for up to 100 active businesses that have a
 * website, no email address and no lookup in the last 30 days. The database
 * refuses while an owner has website lookups off (test businesses excepted).
 */
export function FindMissingEmailsButton({ organisationId, enabled }: { organisationId: string; enabled: boolean }) {
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const run = () =>
    start(async () => {
      const r = await requestEmailLookups({ organisationId, limit: BATCH });
      setOpen(false);
      if (!r.ok) {
        toast.error(r.error);
        return;
      }
      const { requested, more } = r.data;
      if (requested === 0) {
        toast.info("Nothing to look up: every business with a website has an email address or was checked in the last 30 days.");
      } else {
        toast.success(
          `Looking for email addresses on ${requested.toLocaleString("en-AU")} ${requested === 1 ? "website" : "websites"}.${more ? " Run it again for the rest." : ""}`,
        );
      }
    });
  return (
    <AlertDialog open={open} onOpenChange={setOpen}>
      <AlertDialogTrigger asChild>
        <Button variant="outline" size="sm">
          <MailSearchIcon /> Find missing emails
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Find missing email addresses</AlertDialogTitle>
          <AlertDialogDescription>
            {enabled
              ? `Reads the websites of up to ${BATCH} businesses that have a website but no email address (robots.txt, the home page and up to three contact or about pages each). Found addresses are saved without consent: none can be emailed until consent is recorded.`
              : "Website lookups are off, so only test businesses would get a simulated result. An owner can turn lookups on under Settings › Email › Compliance."}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>Cancel</AlertDialogCancel>
          <Button onClick={run} disabled={pending} loading={pending}>
            <MailSearchIcon /> {pending ? "Queuing…" : "Find emails"}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
