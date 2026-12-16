/**
 * RBAC catalogue. The database (public.permissions, public.roles,
 * public.role_permissions) is the enforcement point; this mirror drives UI
 * gating only. tests/db/parity.test.ts keeps both identical.
 */
export const PERMISSIONS = [
  "organisation.manage",
  "members.read",
  "members.manage",
  "audit.read",
  "settings.manage",
  "automation.read",
  "automation.pause",
  "automation.resume",
  "jobs.manage",
  "events.read",
  "exceptions.read",
  "exceptions.manage",
  "costs.read",
  "businesses.read",
  "businesses.manage",
  "discovery.read",
  "discovery.manage",
  "providers.manage",
  "reviews.read",
  "reviews.analyse",
  "reviews.verify",
  "opportunities.read",
  "opportunities.manage",
  "scoring.manage",
  "analytics.read",
  "contacts.read",
  "contacts.manage",
  "compliance.manage",
  "templates.read",
  "templates.manage",
  "templates.approve",
  "campaigns.read",
  "campaigns.manage",
  "campaigns.approve",
  "email.settings",
  "inbox.read",
  "inbox.reply",
  "inbox.resume_automation",
  "pricing.read",
  "pricing.manage",
  "pricing.approve_special",
  "ai.configure",
  "negotiations.read",
  "negotiations.manage",
  "agreements.read",
  "agreements.manage",
  "agreements.verify",
  "terms.manage",
  "cases.read",
  "cases.manage",
  "cases.verify",
  "cases.approve",
  "invoices.read",
  "invoices.manage",
  "invoices.cancel",
  "invoices.write_off",
  "payments.read",
  "payments.import",
  "payments.confirm",
  "banking.manage",
  "experiments.manage",
  "forecasts.run",
  "orders.read",
  "orders.manage",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export const ROLE_KEYS = ["owner", "admin", "operations", "finance", "sales", "analyst", "viewer"] as const;
export type RoleKey = (typeof ROLE_KEYS)[number];

export const ROLE_RANK: Record<RoleKey, number> = {
  owner: 100,
  admin: 90,
  operations: 60,
  finance: 50,
  sales: 40,
  analyst: 30,
  viewer: 10,
};

export const ROLE_PERMISSIONS: Record<RoleKey, readonly Permission[]> = {
  owner: PERMISSIONS,
  admin: PERMISSIONS,
  operations: [
    "members.read", "automation.read", "automation.pause", "jobs.manage",
    "events.read", "exceptions.read", "exceptions.manage",
    "businesses.read", "businesses.manage", "discovery.read", "discovery.manage",
    "reviews.read", "reviews.analyse", "reviews.verify",
    "opportunities.read", "opportunities.manage", "analytics.read",
    "contacts.read", "contacts.manage",
    "templates.read", "templates.manage", "campaigns.read", "campaigns.manage",
    "inbox.read", "inbox.reply", "inbox.resume_automation",
    "pricing.read", "negotiations.read", "negotiations.manage",
    "agreements.read", "agreements.manage", "agreements.verify",
    "cases.read", "cases.manage", "cases.verify", "cases.approve", "invoices.read",
    "orders.read", "orders.manage",
  ],
  finance: [
    "members.read", "automation.read", "automation.pause", "events.read",
    "exceptions.read", "costs.read", "audit.read", "businesses.read", "discovery.read",
    "opportunities.read", "analytics.read",
    "contacts.read", "campaigns.read", "inbox.read",
    "pricing.read", "negotiations.read", "agreements.read", "cases.read",
    "invoices.read", "invoices.manage", "invoices.cancel", "payments.read", "payments.import", "payments.confirm",
    "forecasts.run", "orders.read",
  ],
  sales: [
    "members.read", "automation.read", "automation.pause", "events.read", "exceptions.read",
    "businesses.read", "discovery.read", "reviews.read",
    "opportunities.read", "opportunities.manage", "analytics.read",
    "contacts.read", "contacts.manage",
    "templates.read", "templates.manage", "campaigns.read", "campaigns.manage",
    "inbox.read", "inbox.reply",
    "pricing.read", "negotiations.read", "negotiations.manage",
    "agreements.read", "agreements.manage", "cases.read",
    "orders.read", "orders.manage",
  ],
  analyst: [
    "members.read", "automation.read", "events.read", "exceptions.read", "costs.read",
    "businesses.read", "discovery.read", "reviews.read", "opportunities.read", "analytics.read",
    "templates.read", "campaigns.read",
    "pricing.read", "negotiations.read", "cases.read", "invoices.read", "payments.read",
    "experiments.manage", "forecasts.run", "orders.read",
  ],
  viewer: ["members.read", "events.read", "businesses.read"],
};

export function isPermission(value: string): value is Permission {
  return (PERMISSIONS as readonly string[]).includes(value);
}

export function isRoleKey(value: string): value is RoleKey {
  return (ROLE_KEYS as readonly string[]).includes(value);
}

/** Roles a member of `actorRole` may grant (ranked at or below their own). */
export function assignableRoles(actorRole: RoleKey): RoleKey[] {
  return ROLE_KEYS.filter((role) => ROLE_RANK[role] <= ROLE_RANK[actorRole]);
}

export function hasPermission(granted: Iterable<string>, permission: Permission): boolean {
  for (const p of granted) if (p === permission) return true;
  return false;
}

const AREA_LABELS: Record<string, string> = { organisation: "Company", ai: "AI" };

/**
 * A permission as people read it: "Reviews: verify", "Company: manage". The
 * key itself (e.g. `organisation.manage`) is what the database checks.
 */
export function permissionLabel(permission: string): string {
  const [area = permission, action] = permission.split(".");
  const name = AREA_LABELS[area] ?? area.charAt(0).toUpperCase() + area.slice(1).replaceAll("_", " ");
  return action ? `${name}: ${action.replaceAll("_", " ")}` : name;
}

/** Permission descriptions as stored in the database, in the app's single-company wording. */
export function permissionDescription(description: string): string {
  return description.replace(/\borganisation(s)?\b/gi, (_m, plural: string | undefined) => (plural ? "companies" : "company"));
}
