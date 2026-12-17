"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { BanIcon, RotateCcwIcon, UserPlusIcon, UsersIcon } from "lucide-react";
import { useTransition } from "react";
import { Controller, useForm } from "react-hook-form";
import { toast } from "sonner";
import type { z } from "zod";
import { DataTable, type DataRow } from "@/components/common/data-table";
import { DateTime } from "@/components/common/date-time";
import { SectionCard } from "@/components/common/detail";
import { EmptyState } from "@/components/common/empty-state";
import { SectionHeading } from "@/components/common/page-header";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { assignableRoles, isRoleKey, ROLE_RANK, type RoleKey } from "@/lib/auth/permissions";
import type { MemberRow } from "@/lib/data/queries";
import { addMemberSchema } from "@/lib/validation/schemas";
import { addMember, updateMembership } from "@/server/actions/members";

type AddMemberInput = z.input<typeof addMemberSchema>;

function AddMemberForm({ organisationId, roles }: { organisationId: string; roles: RoleKey[] }) {
  const form = useForm<AddMemberInput>({
    resolver: zodResolver(addMemberSchema),
    defaultValues: { organisationId, email: "", roleKey: "viewer" },
  });
  const submit = form.handleSubmit(async (values) => {
    const result = await addMember(values);
    if (result.ok) {
      toast.success("Member added.");
      form.reset({ organisationId, email: "", roleKey: values.roleKey });
    } else form.setError("email", { message: result.error });
  });
  return (
    <form onSubmit={submit} className="grid gap-3 sm:grid-cols-[1fr_12rem_auto] sm:items-start">
      <Field data-invalid={Boolean(form.formState.errors.email)}>
        <FieldLabel htmlFor="member-email">Email</FieldLabel>
        <Input id="member-email" type="email" autoComplete="off" {...form.register("email")} />
        <FieldDescription>The person must already have a staff account (see README: creating staff).</FieldDescription>
        <FieldError errors={[form.formState.errors.email]} />
      </Field>
      <Field>
        <FieldLabel htmlFor="member-role">Role</FieldLabel>
        <Controller
          control={form.control}
          name="roleKey"
          render={({ field }) => (
            <Select value={field.value} onValueChange={field.onChange}>
              <SelectTrigger id="member-role">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {roles.map((r) => (
                  <SelectItem key={r} value={r}>
                    {humanise(r)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        />
      </Field>
      <Button type="submit" className="sm:mt-6" disabled={form.formState.isSubmitting}>
        {form.formState.isSubmitting ? <Spinner className="text-current" /> : <UserPlusIcon />} Add
      </Button>
    </form>
  );
}

function MemberRowActions({ member, roles, disabled }: { member: MemberRow; roles: RoleKey[]; disabled: boolean }) {
  const [pending, startTransition] = useTransition();
  const save = (roleKey: string, status: "active" | "suspended") =>
    startTransition(async () => {
      const result = await updateMembership({ membershipId: member.id, roleKey, status });
      if (result.ok) toast.success("Membership updated.");
      else toast.error(result.error);
    });
  return (
    <div className="flex justify-end gap-2">
      <Select value={member.role_key} onValueChange={(role) => save(role, member.status)} disabled={disabled || pending}>
        <SelectTrigger className="w-36" aria-label={`Role for ${member.profile.email ?? "member"}`}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {roles.map((r) => (
            <SelectItem key={r} value={r}>
              {humanise(r)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Button
        size="sm"
        variant="outline"
        disabled={disabled || pending} loading={pending}
        onClick={() => save(member.role_key, member.status === "active" ? "suspended" : "active")}
      >
        {member.status === "active" ? <BanIcon /> : <RotateCcwIcon />}
        {member.status === "active" ? "Suspend" : "Reactivate"}
      </Button>
    </div>
  );
}

export function StaffManager({
  organisationId,
  members,
  currentUserId,
  actorRole,
  canManage,
}: {
  organisationId: string;
  members: MemberRow[];
  currentUserId: string;
  actorRole: RoleKey;
  canManage: boolean;
}) {
  const roles = assignableRoles(actorRole);
  const rank = (role: string) => (isRoleKey(role) ? ROLE_RANK[role] : 0);
  const roleOptions = [...new Set(members.map((m) => m.role_key))]
    .sort((a, b) => rank(b) - rank(a))
    .map((r) => ({ value: r, label: humanise(r) }));

  const rows: DataRow[] = members.map((m) => {
    const name = m.profile.full_name ?? m.profile.email ?? "Staff member";
    const outranks = rank(m.role_key) > ROLE_RANK[actorRole];
    const initials =
      name
        .split(/[\s@.]+/)
        .filter(Boolean)
        .slice(0, 2)
        .map((w) => w[0]?.toUpperCase())
        .join("") || "?";
    return {
      id: m.id,
      search: `${m.profile.full_name ?? ""} ${m.profile.email ?? ""} ${m.role_key} ${humanise(m.role_key)} ${humanise(m.status)}`,
      facets: { role: m.role_key, status: m.status },
      sort: { name: name.toLowerCase(), email: m.profile.email ?? null, role: rank(m.role_key), status: m.status, added: m.created_at },
      export: { name, role: humanise(m.role_key), status: humanise(m.status) },
      cells: {
        email: m.profile.email ? <span className="text-xs">{m.profile.email}</span> : null,
        name: (
          <div className="flex items-center gap-3">
            <span
              aria-hidden
              className="flex size-8 shrink-0 items-center justify-center rounded-full bg-surface-200 text-[11px] font-semibold text-foreground-light"
            >
              {initials}
            </span>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-foreground">{name}</span>
                {m.profile.id === currentUserId ? (
                  <Badge variant="outline" className="h-5 px-1.5 text-[11px] font-normal">
                    You
                  </Badge>
                ) : null}
              </div>
              {m.profile.full_name && m.profile.email ? <div className="text-xs text-foreground-lighter">{m.profile.email}</div> : null}
            </div>
          </div>
        ),
        role: <span className="text-foreground-light">{humanise(m.role_key)}</span>,
        status: <StatusBadge tone={toneForStatus(m.status)}>{humanise(m.status)}</StatusBadge>,
        added: (
          <span className="text-xs">
            <DateTime value={m.created_at} />
          </span>
        ),
        manage: canManage ? <MemberRowActions member={m} roles={roles} disabled={outranks || m.profile.id === currentUserId} /> : null,
      },
    };
  });

  return (
    <div className="space-y-6">
      {canManage ? (
        <SectionCard
          title="Add a member"
          icon={UserPlusIcon}
          description={`You can grant roles ranked at or below your own (${humanise(actorRole)}).`}
        >
          <AddMemberForm organisationId={organisationId} roles={roles} />
        </SectionCard>
      ) : null}
      <section className="space-y-3">
        <SectionHeading
          title="Members"
          description="Suspending removes access immediately. The last active owner cannot be removed or demoted."
        />
        <DataTable
          noun="members"
          searchPlaceholder="Name or email"
          columns={[
            { key: "name", header: "Name" },
            { key: "email", header: "Email", hidden: true },
            { key: "role", header: "Role" },
            { key: "status", header: "Status" },
            { key: "added", header: "Added", format: "date", hideBelow: "md" },
            ...(canManage ? [{ key: "manage", header: "Manage", srOnlyHeader: true, align: "right" as const }] : []),
          ]}
          facets={[
            { key: "role", label: "Role", allLabel: "Any role", options: roleOptions },
            {
              key: "status",
              label: "Status",
              allLabel: "Any status",
              options: [
                { value: "active", label: "Active" },
                { value: "suspended", label: "Suspended" },
              ],
            },
          ]}
          rows={rows}
          defaultSort={{ key: "role", dir: "desc" }}
          empty={<EmptyState icon={UsersIcon} title="No members yet" description="People appear here once they are given a role." />}
        />
      </section>
    </div>
  );
}
