import { describe, expect, it } from "vitest";
import {
  assignableRoles,
  hasPermission,
  isPermission,
  isRoleKey,
  PERMISSIONS,
  ROLE_KEYS,
  ROLE_PERMISSIONS,
  ROLE_RANK,
} from "@/lib/auth/permissions";

describe("RBAC mirror", () => {
  it("ranks are unique and owner is highest", () => {
    const ranks = ROLE_KEYS.map((r) => ROLE_RANK[r]);
    expect(new Set(ranks).size).toBe(ranks.length);
    expect(Math.max(...ranks)).toBe(ROLE_RANK.owner);
  });

  it("grants only known permissions, and owner/admin hold all of them", () => {
    for (const role of ROLE_KEYS) {
      for (const p of ROLE_PERMISSIONS[role]) expect(isPermission(p), `${role}:${p}`).toBe(true);
    }
    expect([...ROLE_PERMISSIONS.owner].sort()).toEqual([...PERMISSIONS].sort());
    expect([...ROLE_PERMISSIONS.admin].sort()).toEqual([...PERMISSIONS].sort());
  });

  it("keeps resume (unsafe) stricter than pause (safe)", () => {
    for (const role of ROLE_KEYS) {
      if (ROLE_PERMISSIONS[role].includes("automation.resume")) {
        expect(ROLE_PERMISSIONS[role], role).toContain("automation.pause");
      }
    }
  });

  it("lets members assign only roles at or below their rank", () => {
    expect(assignableRoles("viewer")).toEqual(["viewer"]);
    expect(assignableRoles("admin")).not.toContain("owner");
    expect(assignableRoles("owner")).toContain("owner");
  });

  it("type guards and lookups", () => {
    expect(isRoleKey("finance")).toBe(true);
    expect(isRoleKey("superuser")).toBe(false);
    expect(hasPermission(["events.read"], "events.read")).toBe(true);
    expect(hasPermission(new Set(["events.read"]), "audit.read")).toBe(false);
  });
});
