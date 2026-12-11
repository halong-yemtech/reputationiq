/**
 * Realtime authorisation. Supabase Realtime authorises a private-channel join
 * by evaluating SELECT policies on realtime.messages with realtime.topic()
 * set to the channel topic; the shim reproduces that with a setting.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { eventBroadcastSchema } from "@/lib/events/envelope";
import { addMember, asUser, createOrgWithOwner, createTestDatabase, createUser, type Db, type Tx } from "./harness";

async function visibleMessages(tx: Tx, topic: string): Promise<number> {
  await tx.query("select set_config('realtime.topic', $1, true)", [topic]);
  const r = await tx.query<{ n: number }>("select count(*)::int as n from realtime.messages");
  return r.rows[0]!.n;
}

describe("realtime event broadcasts", () => {
  let db: Db;
  let a: { userId: string; orgId: string };
  let b: { userId: string; orgId: string };

  beforeEach(async () => {
    db = await createTestDatabase();
    a = await createOrgWithOwner(db, "a@example.com", "Org A");
    b = await createOrgWithOwner(db, "b@example.com", "Org B");
  });
  afterEach(async () => {
    await db.close();
  });

  it("broadcasts a compact payload without metadata to the organisation topic", async () => {
    const r = await db.query<{ topic: string; event: string; payload: Record<string, unknown> }>(
      "select topic, event, payload from realtime.messages where topic = $1 order by id",
      [`org:${a.orgId}:events`],
    );
    expect(r.rows.length).toBeGreaterThan(0);
    expect(r.rows[0]!.event).toBe("domain_event");
    expect(r.rows[0]!.payload).not.toHaveProperty("metadata");
    expect(r.rows[0]!.payload).toMatchObject({ event_type: "organisation.created", entity_id: a.orgId });
    // Every broadcast must parse with the schema the browser uses (JSON round-trip as over the wire).
    for (const row of r.rows) {
      const wire = JSON.parse(JSON.stringify(row.payload));
      expect(eventBroadcastSchema.safeParse(wire).success, JSON.stringify(wire)).toBe(true);
    }
  });

  it("lets members with events.read join their own organisation's topic only", async () => {
    expect(await asUser(db, a.userId, (tx) => visibleMessages(tx, `org:${a.orgId}:events`))).toBeGreaterThan(0);
    expect(await asUser(db, b.userId, (tx) => visibleMessages(tx, `org:${a.orgId}:events`))).toBe(0);
  });

  it("denies suspended members, outsiders, malformed and missing topics", async () => {
    const suspended = await createUser(db, "s@example.com");
    await addMember(db, a.orgId, suspended, "viewer");
    await db.query("update public.memberships set status = 'suspended' where profile_id = $1", [suspended]);
    expect(await asUser(db, suspended, (tx) => visibleMessages(tx, `org:${a.orgId}:events`))).toBe(0);

    const outsider = await createUser(db, "o@example.com");
    expect(await asUser(db, outsider, (tx) => visibleMessages(tx, `org:${a.orgId}:events`))).toBe(0);
    expect(await asUser(db, a.userId, (tx) => visibleMessages(tx, "org:not-a-uuid:events"))).toBe(0);
    expect(await asUser(db, a.userId, (tx) => visibleMessages(tx, ""))).toBe(0);
  });
});
