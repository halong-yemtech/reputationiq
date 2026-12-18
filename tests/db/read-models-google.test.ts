/**
 * Read-model contract for Google report emails: the RPC and selects the Google emails tab, the
 * customer file, Settings › Email and the live signal use, run as signed-in staff after a JSON
 * round trip (as PostgREST returns them), parsed with the UI's Zod schemas from
 * src/lib/data/google-emails.ts.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  GOOGLE_EMAIL_BODY_COLUMNS,
  GOOGLE_EMAIL_SETTINGS_COLUMNS,
  GOOGLE_EMAIL_SIGNAL_COLUMNS,
  googleEmailBodySchema,
  googleEmailSettingsSchema,
  googleEmailSignalSchema,
  googleEmailsSchema,
  reportedItemsOf,
} from "@/lib/data/google-emails";
import { z } from "zod";
import { asUser } from "./harness";
import { drainJobs } from "./discovery-helpers";
import { createGoogleWorld, GOOGLE_ADDRESS, ingestGoogleEmail, type GoogleWorld } from "./google-helpers";

let w: GoogleWorld;
const wire = (value: unknown) => JSON.parse(JSON.stringify(value)) as unknown;
const rpc = (user: string, sql: string, params: unknown[]) =>
  asUser(w.db, user, async (tx) => wire((await tx.query<{ v: unknown }>(sql, params)).rows[0]?.v));
const select = (user: string, columns: string, table: string) =>
  asUser(w.db, user, async (tx) =>
    wire((await tx.query<{ rows: unknown }>(`select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) as rows from (select ${columns} from public.${table}) x`)).rows[0]?.rows),
  );

beforeAll(async () => {
  w = await createGoogleWorld();
  const send = (subject: string, text: string, to = [GOOGLE_ADDRESS]) => ingestGoogleEmail(w.db, { subject, text, to });
  // Matched by reference (to confirm), matched by business and reviewer (for information), unmatched (to dismiss),
  // and Gmail's forwarding confirmation.
  await send("Case ID 1-2345678901234", "We've removed the review.\nCase ID: 1-2345678901234");
  await send("We received your request", "We've received your request.\nBusiness: Smith Electrical\nReviewer: Dan W.\nReference number: 7-9876543210987");
  await send("About a review", "Something about a review.");
  await ingestGoogleEmail(w.db, {
    from: "forwarding-noreply@google.com",
    to: [GOOGLE_ADDRESS],
    subject: "(#123456789) Gmail Forwarding Confirmation - Receive Mail from owner@gmail.com",
    text: "owner@gmail.com has requested to automatically forward mail.\nConfirmation code: 123456789\nhttps://mail-settings.google.com/mail/vf-%5BA%5D-b",
  });
  await drainJobs(w.db);
  const ids = await w.db.query<{ id: string; kind: string }>("select id, kind from public.google_report_emails order by received_at, id");
  const byKind = Object.fromEntries(ids.rows.map((r) => [r.kind, r.id]));
  await asUser(w.db, w.ops, (tx) => tx.query("select public.confirm_google_report_email($1, $2::uuid[], 'removed', null)", [byKind.removed, [w.items.jane]]));
  await asUser(w.db, w.ops, (tx) => tx.query("select public.dismiss_google_report_email($1, 'Not about our reports')", [byKind.unknown]));
});

afterAll(async () => {
  await w.db.close();
});

describe("Google report email read models parse real database output", () => {
  it("get_google_report_emails: the list", async () => {
    const data = googleEmailsSchema.parse(await rpc(w.analyst, "select public.get_google_report_emails($1) as v", [w.orgId]));
    expect(data.emails.map((e) => [e.kind, e.status, e.match_method]).sort()).toEqual([
      ["received", "info", "business_reviewer"],
      ["removed", "confirmed", "reference"],
      ["unknown", "dismissed", null],
    ]);
    const removed = data.emails.find((e) => e.kind === "removed")!;
    expect(removed.order).toMatchObject({ id: w.orderA, order_label: "ORD2026-001", business_name: "Joe's Plumbing Pty Ltd", status: "accepted" });
    expect(removed.report).toMatchObject({ id: w.reports.a1, part: 1, google_reference: "Case 1-2345678901234" });
    expect(removed.confirmed_item_ids).toEqual([w.items.jane]);
    expect(data.counts).toEqual({ total: 3, pending: 0, info: 1, confirmed: 1, dismissed: 1, unmatched: 0, needs_info: 0 });
    // Reviews still waiting, in the orders of open emails only (order B's email is for information).
    expect(reportedItemsOf(data, w.orderB).map((i) => i.id)).toEqual([w.items.dan]);
    expect(reportedItemsOf(data, w.orderA)).toEqual([]);
    expect(data.open_reports.map((r) => r.id).sort()).toEqual([w.reports.a1, w.reports.a2, w.reports.b1].sort());
    expect(data.last_received_at).not.toBeNull();
  });

  it("get_google_report_emails: one order (customer file)", async () => {
    const data = googleEmailsSchema.parse(await rpc(w.owner, "select public.get_google_report_emails($1, $2) as v", [w.orgId, w.orderA]));
    expect(data.emails.map((e) => e.kind)).toEqual(["removed"]);
    expect(data.open_reports).toEqual([]);
    expect(data.counts.total).toBe(1);
  });

  it("the email's text, the settings and the signal rows", async () => {
    const bodies = z.array(googleEmailBodySchema).parse(await select(w.analyst, GOOGLE_EMAIL_BODY_COLUMNS, "google_report_emails"));
    expect(bodies.find((b) => b.kind === "removed")?.body_text).toMatch(/We've removed the review/);
    const settings = z.array(googleEmailSettingsSchema).parse(await select(w.owner, GOOGLE_EMAIL_SETTINGS_COLUMNS, "google_email_settings"));
    expect(settings).toEqual([
      expect.objectContaining({ inbound_address: GOOGLE_ADDRESS, forwarding_code: "123456789", forwarding_requested_by: "owner@gmail.com" }),
    ]);
    const signals = z.array(googleEmailSignalSchema).parse(await select(w.analyst, GOOGLE_EMAIL_SIGNAL_COLUMNS, "google_report_emails"));
    expect(signals.map((s) => s.status).sort()).toEqual(["confirmed", "dismissed", "info"]);
  });
});
