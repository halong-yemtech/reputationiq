import { z } from "zod";
import { isPermission } from "./permissions";

/** Shape of public.get_my_context(); parsed by the session data access layer. */
export const membershipSchema = z.object({
  membership_id: z.uuid(),
  organisation_id: z.uuid(),
  organisation_name: z.string(),
  organisation_slug: z.string(),
  execution_mode: z.enum(["simulation", "live"]),
  role_key: z.string(),
  role_name: z.string(),
  role_rank: z.number().int(),
  permissions: z.array(z.string()).transform((list) => list.filter(isPermission)),
});

export const staffContextSchema = z.object({
  profile: z.object({ id: z.uuid(), email: z.string().nullable(), full_name: z.string().nullable() }).nullable(),
  memberships: z.array(membershipSchema),
});

export type Membership = z.infer<typeof membershipSchema>;
export type StaffContext = z.infer<typeof staffContextSchema>;
