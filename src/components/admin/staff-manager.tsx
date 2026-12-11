"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { UserPlusIcon } from "lucide-react";
import { useTransition } from "react";
import { Controller, useForm } from "react-hook-form";
import { toast } from "sonner";
import type { z } from "zod";
import { DateTime } from "@/components/common/date-time";
import { StatusBadge, humanise, toneForStatus } from "@/components/common/status-badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { assignableRoles, ROLE_RANK, type RoleKey } from "@/lib/auth/permissions";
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
        <UserPlusIcon /> Add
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
        disabled={disabled || pending}
        onClick={() => save(member.role_key, member.status === "active" ? "suspended" : "active")}
      >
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
  return (
    <div className="space-y-6">
      {canManage ? (
        <Card>
          <CardHeader>
            <CardTitle>Add a member</CardTitle>
            <CardDescription>You can grant roles ranked at or below your own ({humanise(actorRole)}).</CardDescription>
          </CardHeader>
          <CardContent>
            <AddMemberForm organisationId={organisationId} roles={roles} />
          </CardContent>
        </Card>
      ) : null}
      <Card>
        <CardHeader>
          <CardTitle>Members</CardTitle>
          <CardDescription>
            Suspending removes access immediately. The last active owner cannot be removed or demoted.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Role</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Added</TableHead>
                {canManage ? <TableHead className="text-right">Manage</TableHead> : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {members.map((m) => {
                const outranks = ROLE_RANK[m.role_key as RoleKey] > ROLE_RANK[actorRole];
                return (
                  <TableRow key={m.id}>
                    <TableCell>
                      <div className="font-medium">{m.profile.full_name ?? m.profile.email}</div>
                      <div className="text-xs text-muted-foreground">{m.profile.email}</div>
                    </TableCell>
                    <TableCell>{humanise(m.role_key)}</TableCell>
                    <TableCell>
                      <StatusBadge tone={toneForStatus(m.status)}>{humanise(m.status)}</StatusBadge>
                    </TableCell>
                    <TableCell>
                      <DateTime value={m.created_at} />
                    </TableCell>
                    {canManage ? (
                      <TableCell>
                        <MemberRowActions member={m} roles={roles} disabled={outranks || m.profile.id === currentUserId} />
                      </TableCell>
                    ) : null}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
