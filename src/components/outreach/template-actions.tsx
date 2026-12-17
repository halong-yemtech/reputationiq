"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { ArchiveIcon, BadgeCheckIcon, CopyPlusIcon, PlusIcon, SendIcon, Undo2Icon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { Controller, useForm } from "react-hook-form";
import { toast } from "sonner";
import { z } from "zod";
import { ReasonDialog } from "@/components/common/reason-dialog";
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
import { Field, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TEMPLATE_CATEGORIES, TEMPLATE_CATEGORY_LABELS } from "@/lib/email/variables";
import { saveEmailTemplate, saveTemplateVersion, sendTestEmail, setTemplateVersionStatus } from "@/server/actions/email";

const newTemplateSchema = z.object({
  category: z.enum(TEMPLATE_CATEGORIES),
  name: z.string().trim().min(3, "At least 3 characters.").max(120),
  isCommercial: z.boolean(),
});

export function NewTemplateDialog({ organisationId }: { organisationId: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const form = useForm<z.infer<typeof newTemplateSchema>>({
    resolver: zodResolver(newTemplateSchema),
    defaultValues: { category: "initial_outreach", name: "", isCommercial: true },
  });
  const submit = form.handleSubmit(async (v) => {
    const r = await saveEmailTemplate({ organisationId, ...v });
    if (r.ok) {
      setOpen(false);
      router.push(`/email/templates/${r.data}`);
    } else form.setError("name", { message: r.error });
  });
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button>
          <PlusIcon /> New template
        </Button>
      </DialogTrigger>
      <DialogContent>
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>New template</DialogTitle>
            <DialogDescription>You supply the wording. Drafts are reviewed and approved before they can be sent.</DialogDescription>
          </DialogHeader>
          <Field>
            <FieldLabel htmlFor="nt-cat">Category</FieldLabel>
            <Controller
              control={form.control}
              name="category"
              render={({ field }) => (
                <Select value={field.value} onValueChange={field.onChange}>
                  <SelectTrigger id="nt-cat" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {TEMPLATE_CATEGORIES.map((c) => (
                      <SelectItem key={c} value={c}>
                        {TEMPLATE_CATEGORY_LABELS[c]}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            />
          </Field>
          <Field data-invalid={Boolean(form.formState.errors.name)}>
            <FieldLabel htmlFor="nt-name">Name</FieldLabel>
            <Input id="nt-name" {...form.register("name")} />
            <FieldError errors={[form.formState.errors.name]} />
          </Field>
          <Field orientation="horizontal">
            <Controller
              control={form.control}
              name="isCommercial"
              render={({ field }) => <Checkbox id="nt-com" checked={field.value} onCheckedChange={(c) => field.onChange(c === true)} />}
            />
            <FieldLabel htmlFor="nt-com">Commercial message (consent, sender identification and unsubscribe required)</FieldLabel>
          </Field>
          <DialogFooter>
            <Button type="submit" disabled={form.formState.isSubmitting}>
              <PlusIcon /> Create
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function TemplateVersionActions({
  templateId,
  version,
  canManage,
  canApprove,
  identities,
}: {
  templateId: string;
  version: {
    id: string;
    status: string;
    subject: string;
    text_body: string;
    html_body: string | null;
    variables: { name: string; required: boolean }[];
    locked_claims: string[];
  };
  canManage: boolean;
  canApprove: boolean;
  identities: { id: string; label: string }[];
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [identity, setIdentity] = useState(identities[0]?.id ?? "");
  const act = (action: "submit" | "approve" | "reject" | "retire", note?: string) =>
    setTemplateVersionStatus({ versionId: version.id, action, note });

  return (
    <div className="flex flex-wrap items-center gap-2">
      {canManage && version.status === "draft" ? (
        <Button
          disabled={pending} loading={pending}
          onClick={() =>
            start(async () => {
              const r = await act("submit");
              if (r.ok) toast.success("Submitted for review.");
              else toast.error(r.error);
            })
          }
        >
          <SendIcon /> Submit for review
        </Button>
      ) : null}
      {canApprove && version.status === "in_review" ? (
        <>
          <Button
            disabled={pending} loading={pending}
            onClick={() =>
              start(async () => {
                const r = await act("approve");
                if (r.ok) toast.success("Approved. This version can no longer change.");
                else toast.error(r.error);
              })
            }
          >
            <BadgeCheckIcon /> Approve
          </Button>
          <ReasonDialog
            trigger={
              <Button variant="outline">
                <Undo2Icon /> Send back
              </Button>
            }
            title="Send back to draft"
            description="Explain what needs to change."
            confirmLabel="Send back"
            required
            onConfirm={(note) => act("reject", note)}
          />
        </>
      ) : null}
      {canApprove && version.status !== "retired" ? (
        <ReasonDialog
          trigger={
            <Button variant="ghost">
              <ArchiveIcon /> Retire
            </Button>
          }
          title="Retire this version"
          description="Campaigns using it stop sending this step and the message is blocked for review."
          confirmLabel="Retire"
          required
          destructive
          onConfirm={(note) => act("retire", note)}
        />
      ) : null}
      {canManage ? (
        <Button
          variant="outline"
          disabled={pending} loading={pending}
          onClick={() =>
            start(async () => {
              const r = await saveTemplateVersion({
                templateId,
                subject: version.subject,
                textBody: version.text_body,
                htmlBody: version.html_body ?? undefined,
                requiredVariables: version.variables.filter((v) => v.required).map((v) => v.name),
                lockedClaims: version.locked_claims,
              });
              if (r.ok) router.push(`/email/templates/${templateId}?version=${r.data}`);
              else toast.error(r.error);
            })
          }
        >
          <CopyPlusIcon /> New version from this
        </Button>
      ) : null}
      {canManage && identities.length > 0 && version.status !== "retired" ? (
        <div className="flex items-center gap-2">
          <Select value={identity} onValueChange={setIdentity}>
            <SelectTrigger className="w-48" aria-label="Sending identity">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {identities.map((i) => (
                <SelectItem key={i.id} value={i.id}>
                  {i.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Button
            variant="ghost"
            disabled={pending || !identity} loading={pending}
            onClick={() =>
              start(async () => {
                const r = await sendTestEmail({ versionId: version.id, identityId: identity });
                if (r.ok) toast.success("Test queued to your own address (simulated provider in simulation).");
                else toast.error(r.error);
              })
            }
          >
            <SendIcon /> Send test to me
          </Button>
        </div>
      ) : null}
    </div>
  );
}
