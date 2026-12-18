/**
 * Google report emails (owner decisions of 2026-12-17): Google's emails about
 * review reports arrive through the MailerSend inbound webhook, are recognised
 * (sent to the Google inbound address, or from a Google address about reviews
 * and not a reply in one of our threads), read by the worker, matched to a report, and only
 * ever suggest Google's decision: staff confirm it through record_review_outcome.
 *
 * Inbound email is simulated as the webhook stores it (ingest_email_event as the
 * service role) and processed by the real worker and handler.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { classifyInbound } from "@/lib/email/inbound-rules";
import { EVENT_CATALOG, type EventType } from "@/lib/events/catalog";
import { emailProcessInboundHandler } from "@/lib/jobs/handlers/email-process-inbound";
import { defineHandler, type JobHandler } from "@/lib/jobs/types";
import { asUser, createOrgWithOwner, expectSqlState, makeEverythingDue } from "./harness";
import { drainJobs, workOnce } from "./discovery-helpers";
import {
  createGoogleWorld,
  GOOGLE_ADDRESS,
  IDENTITY_ADDRESS,
  ingestGoogleEmail,
  TEST_INBOX,
  type GoogleMail,
  type GoogleWorld,
} from "./google-helpers";

let w: GoogleWorld;

const rows = <T = Record<string, unknown>>(user: string, sql: string, params: unknown[] = []) =>
  asUser(w.db, user, (tx) => tx.query<T>(sql, params)).then((r) => r.rows);
const value = async <T,>(user: string, sql: string, params: unknown[] = []) => (await rows<{ v: T }>(user, sql, params))[0]!.v;
const as = (user: string, sql: string, params: unknown[] = []) => asUser(w.db, user, (tx) => tx.query(sql, params));
const ingest = (mail: GoogleMail) => ingestGoogleEmail(w.db, mail);

interface EmailRow {
  id: string;
  kind: string;
  status: string;
  references: string[];
  hints: Record<string, string | null>;
  matched_report_id: string | null;
  matched_order_id: string | null;
  match_method: string | null;
  match_note: string | null;
  google_sender: boolean;
  confirmed_outcome: string | null;
  confirmed_item_ids: string[];
  decided_by: string | null;
  decision_note: string | null;
}

/** Receives an email, runs the worker, and returns the Google email recorded for it (if any). */
async function receive(mail: GoogleMail): Promise<{ inboundId: string; email: EmailRow | null }> {
  const stored = await ingest(mail);
  expect(stored.stored, JSON.stringify(stored)).toBe(true);
  await drainJobs(w.db);
  const r = await w.db.query<EmailRow>('select * from public.google_report_emails where inbound_email_id = $1', [stored.inbound_id]);
  return { inboundId: stored.inbound_id!, email: r.rows[0] ?? null };
}

const removedFor = (reference: string) => ({
  subject: `Your review removal request: Case ID ${reference}`,
  text: `Hello,\n\nAfter reviewing the content you reported, we've removed the review because it violates our policies.\n\nCase ID: ${reference}\n`,
});

const inbound = async (id: string) =>
  (
    await w.db.query<{ route: string; conversation_id: string | null; processed_at: string | null; classifier_key: string | null; category: string | null }>(
      "select route, conversation_id, processed_at, classifier_key, category from public.inbound_emails where id = $1",
      [id],
    )
  ).rows[0]!;

const itemRow = async (id: string) =>
  (
    await w.db.query<{ status: string; outcome_basis: string | null; outcome_note: string | null; outcome_by: string | null }>(
      "select status, outcome_basis, outcome_note, outcome_by from public.review_order_items where id = $1",
      [id],
    )
  ).rows[0]!;

const events = async (type: EventType) =>
  (await w.db.query<{ entity_id: string; metadata: Record<string, unknown> }>(
    "select entity_id, metadata from public.domain_events where organisation_id = $1 and event_type = $2 order by seq",
    [w.orgId, type],
  )).rows;

beforeEach(async () => {
  w = await createGoogleWorld();
});
afterEach(async () => {
  await w.db.close();
});

describe("the Google inbound address", () => {
  it("is normalised, audited and evented; a new address clears Gmail's confirmation", async () => {
    const settings = await w.db.query<{ inbound_address: string }>("select inbound_address from public.google_email_settings where organisation_id = $1", [w.orgId]);
    expect(settings.rows[0]?.inbound_address).toBe(GOOGLE_ADDRESS);
    expect((await events("google_email.settings_changed")).map((e) => e.metadata)).toEqual([{ address_set: true }]);
    const audit = await w.db.query("select 1 from public.audit_logs where organisation_id = $1 and action = 'google_email.settings_changed'", [w.orgId]);
    expect(audit.rows.length).toBe(1);

    await w.db.query("update public.google_email_settings set forwarding_code = '123456789', forwarding_received_at = now() where organisation_id = $1", [w.orgId]);
    await as(w.owner, "select public.set_google_inbound_address($1, $2)", [w.orgId, GOOGLE_ADDRESS]);
    expect((await w.db.query("select forwarding_code from public.google_email_settings where organisation_id = $1", [w.orgId])).rows[0]).toEqual({
      forwarding_code: "123456789",
    });
    await as(w.owner, "select public.set_google_inbound_address($1, 'other-route@inbound.riq.example')", [w.orgId]);
    expect((await w.db.query("select forwarding_code from public.google_email_settings where organisation_id = $1", [w.orgId])).rows[0]).toEqual({
      forwarding_code: null,
    });
    await as(w.owner, "select public.set_google_inbound_address($1, '')", [w.orgId]);
    expect((await events("google_email.settings_changed")).at(-1)?.metadata).toEqual({ address_set: false });
  });

  it("refuses addresses that would turn replies, Gmail or the test inbox into Google's emails", async () => {
    const set = (address: string, user = w.owner) => as(user, "select public.set_google_inbound_address($1, $2)", [w.orgId, address]);
    await expectSqlState(set("not an address"), "22023");
    await expectSqlState(set("owner@gmail.com"), "22023");
    await expectSqlState(set("noreply@google.com"), "22023");
    await expectSqlState(set("reply+abcdef0123456789@reply.riq.example"), "22023");
    await expectSqlState(set(IDENTITY_ADDRESS), "23514");
    await expectSqlState(set(TEST_INBOX), "23514");
    // Owners and admins only (email.settings).
    await expectSqlState(set("x@inbound.riq.example", w.ops), "42501");
    await expectSqlState(set("x@inbound.riq.example", w.analyst), "42501");
    // One organisation per address.
    const other = await createOrgWithOwner(w.db, "other@else.example", "Other Co");
    await expectSqlState(asUser(w.db, other.userId, (tx) => tx.query("select public.set_google_inbound_address($1, $2)", [other.orgId, GOOGLE_ADDRESS])), "23505");
  });
});

describe("recognising Google's emails", () => {
  it("records an email sent to the Google inbound address, off the reply path", async () => {
    const { inboundId, email } = await receive(removedFor("1-2345678901234"));
    expect(email).toMatchObject({ kind: "removed", status: "pending", google_sender: true, references: ["1-2345678901234"] });
    expect(await inbound(inboundId)).toMatchObject({ route: "google", conversation_id: null, classifier_key: "google_report", category: null });
    expect((await inbound(inboundId)).processed_at).not.toBeNull();
  });

  it("never touches conversations, sequences, suppression or unsubscribes", async () => {
    const before = await w.db.query("select status, unread_count, last_inbound_at, automation_paused from public.conversations where id = $1", [w.conversation]);
    const { inboundId, email } = await receive({
      // Also addressed to the conversation's reply alias, from the conversation's own contact, with words that would unsubscribe a reply.
      to: [GOOGLE_ADDRESS, `reply+${"ab".repeat(16)}@reply.riq.example`],
      subject: "Please unsubscribe me: the review has been removed",
      text: "Unsubscribe. Stop emailing me. The review you reported has been removed.",
    });
    expect(email?.kind).toBe("removed");
    expect((await inbound(inboundId)).conversation_id).toBeNull();
    const after = await w.db.query("select status, unread_count, last_inbound_at, automation_paused from public.conversations where id = $1", [w.conversation]);
    expect(after.rows).toEqual(before.rows);
    const suppressed = await w.db.query("select 1 from public.suppression_entries where organisation_id = $1", [w.orgId]);
    expect(suppressed.rows).toEqual([]);
    expect(await events("email.replied")).toEqual([]);
    expect(await events("contact.unsubscribed")).toEqual([]);
    const unmatched = await w.db.query("select 1 from public.exception_records where organisation_id = $1 and category = 'email.unmatched_inbound'", [w.orgId]);
    expect(unmatched.rows).toEqual([]);
    // The inbox's unmatched view lists replies only.
    const list = await value<unknown[]>(w.owner, "select public.list_unmatched_inbound($1) as v", [w.orgId]);
    expect(list).toEqual([]);
  });

  it("records an email from a Google address about a review that reached a sending identity", async () => {
    const before = await w.db.query("select status, unread_count, last_inbound_at from public.conversations where id = $1", [w.conversation]);
    // The fixture conversation's contact is this Google sender, so ingestion links it by sender alone:
    // that is not a reply in a thread, and the link is removed when it is recorded as Google's.
    const { inboundId, email } = await receive({ to: [IDENTITY_ADDRESS], subject: "Your report", text: "Thanks for your report about a review. We've received your request." });
    expect(email).toMatchObject({ kind: "received", status: "info", google_sender: true });
    expect(await inbound(inboundId)).toMatchObject({ route: "google", conversation_id: null });
    const after = await w.db.query("select status, unread_count, last_inbound_at from public.conversations where id = $1", [w.conversation]);
    expect(after.rows).toEqual(before.rows);
    expect(await events("email.replied")).toEqual([]);
  });

  it("keeps Google's other email, and everyone else's, on the reply path", async () => {
    const security = await receive({ to: [IDENTITY_ADDRESS], subject: "Security alert", text: "A new sign-in to your account." });
    expect(security.email).toBeNull();
    expect(await inbound(security.inboundId)).toMatchObject({ route: "reply", classifier_key: "rules", category: "unknown" });
    const person = await receive({ to: [IDENTITY_ADDRESS], from: "someone@business.example", subject: "Your review", text: "The review has been removed." });
    expect(person.email).toBeNull();
    expect((await inbound(person.inboundId)).route).toBe("reply");
    expect(await ingest({ to: ["nobody@elsewhere.example"], subject: "x", text: "the review" })).toMatchObject({ stored: false, reason: "unknown_recipient" });
  });

  it("records a non-Google sender at the Google address as not from Google", async () => {
    const { email } = await receive({ from: "owner@gmail.example", subject: "FYI", text: "See below." });
    expect(email).toMatchObject({ kind: "unknown", status: "pending", google_sender: false });
  });

  it("does not record the same email twice", async () => {
    const mail = { ...removedFor("1-2345678901234"), messageId: "<same@mail.gmail.com>" };
    await receive(mail);
    const again = await ingest(mail);
    expect(again.duplicate).toBe(true);
    await drainJobs(w.db);
    expect((await w.db.query("select count(*)::int as n from public.google_report_emails")).rows[0]).toEqual({ n: 1 });
  });

  it("stores Gmail's forwarding confirmation for the setup card", async () => {
    const { inboundId, email } = await receive({
      from: "forwarding-noreply@google.com",
      to: [GOOGLE_ADDRESS],
      subject: "(#123456789) Gmail Forwarding Confirmation - Receive Mail from owner@gmail.com",
      text:
        "owner@gmail.com has requested to automatically forward mail to your email address.\nConfirmation code: 123456789\n\n" +
        "https://mail-settings.google.com/mail/vf-%5BABC%5D-xyz\n\nTo cancel: https://mail-settings.google.com/mail/uf-%5BABC%5D-xyz",
    });
    expect(email).toBeNull();
    expect((await inbound(inboundId)).route).toBe("google");
    const settings = await rows(w.owner, "select forwarding_code, forwarding_link, forwarding_requested_by from public.google_email_settings");
    expect(settings).toEqual([
      { forwarding_code: "123456789", forwarding_link: "https://mail-settings.google.com/mail/vf-%5BABC%5D-xyz", forwarding_requested_by: "owner@gmail.com" },
    ]);
    expect((await events("google_email.forwarding_confirmation")).map((e) => e.metadata)).toEqual([{ has_code: true, has_link: true }]);
    // Only a Gmail settings link can ever be stored.
    await expectSqlState(
      w.db.query("update public.google_email_settings set forwarding_link = 'https://evil.example/mail/vf-x' where organisation_id = $1", [w.orgId]),
      "23514",
    );
  });

  it("fails closed when an old worker takes Google's email for a reply", async () => {
    // The worker before this feature: every email goes to inbound_process_record.
    const legacy = defineHandler({
      ...emailProcessInboundHandler,
      async run(ctx) {
        const lease = { p_job_id: ctx.job.jobId, p_lease_token: ctx.job.leaseToken };
        const begin = await ctx.rpc.call("inbound_process_begin", { p_inbound_id: ctx.job.event!.entity_id, ...lease }, z.object({ inbound: z.object({ id: z.uuid(), subject: z.string().nullable(), text: z.string().nullable() }) }).loose());
        await ctx.rpc.call(
          "inbound_process_record",
          { p_inbound_id: begin.inbound.id, ...lease, p_classification: classifyInbound({ subject: begin.inbound.subject, text: begin.inbound.text, autoSubmitted: false }) },
          z.object({ duplicate: z.boolean() }).loose(),
        );
        return {};
      },
    });
    const stored = await ingest(removedFor("1-2345678901234"));
    await makeEverythingDue(w.db);
    await workOnce(w.db, new Map([[legacy.key, legacy as JobHandler<unknown>]]));
    await makeEverythingDue(w.db);
    await workOnce(w.db, new Map([[legacy.key, legacy as JobHandler<unknown>]]));
    const job = await w.db.query<{ status: string; last_error: string }>(
      "select status, last_error from public.background_jobs where handler_key = 'email.process_inbound' order by created_at desc limit 1",
    );
    expect(job.rows[0]?.last_error).toMatch(/Google inbound address/);
    expect(await inbound(stored.inbound_id!)).toMatchObject({ processed_at: null, category: null });
    // The current worker then records it.
    await drainJobs(w.db);
    expect((await w.db.query("select kind from public.google_report_emails")).rows).toEqual([{ kind: "removed" }]);
  });
});

describe("matching an email to a report", () => {
  it("by Google's reference, ignoring case, spacing and brackets", async () => {
    const { email } = await receive({ subject: "Update on your request", text: "The review has been removed.\nCase ID: [1-2345678901234]" });
    expect(email).toMatchObject({ matched_report_id: w.reports.a1, matched_order_id: w.orderA, match_method: "reference", match_note: null });
  });

  it("by the business of an open order and the reviewer of one of its reported reviews", async () => {
    const b = await receive({ subject: "Review update", text: "We've removed the review.\n\nBusiness: Smith Electrical\nReview by: Dan W" });
    expect(b.email).toMatchObject({ matched_order_id: w.orderB, matched_report_id: w.reports.b1, match_method: "business_reviewer" });
    const a2 = await receive({ subject: "Review update", text: "The review doesn't violate our policies, so it won't be removed.\n\nBusiness: Joe's Plumbing\nReviewer: cara p." });
    expect(a2.email).toMatchObject({ kind: "not_removed", matched_order_id: w.orderA, matched_report_id: w.reports.a2, match_method: "business_reviewer" });
  });

  it("leaves an email unmatched when nothing, or more than one report, fits", async () => {
    const none = await receive({ subject: "Review update", text: "We've removed the review.\n\nBusiness: Unknown Bakery\nReview by: Jane D." });
    expect(none.email).toMatchObject({ matched_order_id: null, match_method: null, status: "pending" });
    expect(none.email?.match_note).toMatch(/match no review/);
    const wrongReviewer = await receive({ subject: "Review update", text: "Business: Joe's Plumbing\nReview by: Someone Else\nWe received your request." });
    expect(wrongReviewer.email).toMatchObject({ matched_order_id: null, status: "info" });
    // The same reference on two reports is ambiguous.
    await as(w.owner, "select public.set_google_reference($1, '1-9999999999999')", [w.reports.a2]);
    await as(w.owner, "select public.set_google_reference($1, '1-9999999999999')", [w.reports.b1]);
    const twice = await receive(removedFor("1-9999999999999"));
    expect(twice.email).toMatchObject({ matched_order_id: null, match_method: null });
    expect(twice.email?.match_note).toMatch(/on 2 reports/);
  });
});

describe("confirming Google's decision", () => {
  it("records the outcome through record_review_outcome, for the chosen reported reviews only", async () => {
    const { email } = await receive(removedFor("1-2345678901234"));
    const result = await value<{ status: string; items: number }>(
      w.ops,
      "select public.confirm_google_report_email($1, $2::uuid[], 'removed', null) as v",
      [email!.id, [w.items.jane]],
    );
    expect(result).toMatchObject({ status: "confirmed", items: 1 });
    const jane = await itemRow(w.items.jane);
    expect(jane).toMatchObject({ status: "removed", outcome_basis: "google_decision", outcome_by: w.ops });
    expect(jane.outcome_note).toMatch(/^Google's email of \d{1,2} \w+ \d{4} \("Your review removal request: Case ID 1-2345678901234"\), reference 1-2345678901234\.$/);
    expect((await itemRow(w.items.bob)).status).toBe("reported");
    const after = (await w.db.query<EmailRow>("select * from public.google_report_emails where id = $1", [email!.id])).rows[0]!;
    expect(after).toMatchObject({ status: "confirmed", confirmed_outcome: "removed", confirmed_item_ids: [w.items.jane], decided_by: w.ops });
    // The outcome's own audit and event, then the email's.
    expect((await events("order.review_outcome")).map((e) => e.metadata)).toEqual([
      { business_id: expect.any(String), item_id: w.items.jane, outcome: "removed", basis: "google_decision" },
    ]);
    expect((await events("google_email.changed")).map((e) => e.metadata)).toEqual([{ change: "confirmed", status: "confirmed", order_id: w.orderA }]);
    const audit = await w.db.query<{ action: string }>(
      "select action from public.audit_logs where organisation_id = $1 and action in ('order.review_outcome', 'google_email.confirmed') order by id",
      [w.orgId],
    );
    expect(audit.rows.map((a) => a.action)).toEqual(["order.review_outcome", "google_email.confirmed"]);
    // Once only.
    await expectSqlState(as(w.ops, "select public.confirm_google_report_email($1, $2::uuid[], 'removed', null)", [email!.id, [w.items.bob]]), "23514");
  });

  it("refuses reviews of another order, reviews not waiting for Google, and anything without cases.verify", async () => {
    const { email } = await receive(removedFor("1-2345678901234"));
    const confirm = (user: string, ids: string[], outcome = "removed", note: string | null = null) =>
      as(user, "select public.confirm_google_report_email($1, $2::uuid[], $3, $4)", [email!.id, ids, outcome, note]);
    await expectSqlState(confirm(w.ops, [w.items.dan]), "23514");
    // All or nothing: one wrong review and none is recorded.
    await expectSqlState(confirm(w.ops, [w.items.jane, w.items.dan]), "23514");
    expect((await itemRow(w.items.jane)).status).toBe("reported");
    await as(w.owner, "select public.record_review_outcome($1, 'stays_online', 'google_decision', 'Recorded by hand from Google.')", [w.items.bob]);
    await expectSqlState(confirm(w.ops, [w.items.bob]), "23514");
    await expectSqlState(confirm(w.ops, []), "22023");
    await expectSqlState(confirm(w.ops, [w.items.jane], "maybe"), "22023");
    await expectSqlState(confirm(w.sales, [w.items.jane]), "42501");
    await expectSqlState(confirm(w.analyst, [w.items.jane]), "42501");
    await expectSqlState(confirm(w.viewer, [w.items.jane]), "42501");
    expect((await itemRow(w.items.jane)).status).toBe("reported");
  });

  it("needs the person's words to go against the reading, or to trust a sender that is not Google", async () => {
    const { email } = await receive(removedFor("1-2345678901234"));
    const confirm = (outcome: string, note: string | null) =>
      as(w.ops, "select public.confirm_google_report_email($1, $2::uuid[], $3, $4)", [email!.id, [w.items.jane], outcome, note]);
    await expectSqlState(confirm("stays_online", null), "22023");
    await expectSqlState(confirm("stays_online", "too short"), "22023");
    await confirm("stays_online", "Google's second paragraph says the review stays.");
    expect(await itemRow(w.items.jane)).toMatchObject({ status: "stays_online", outcome_basis: "google_decision" });
    expect((await itemRow(w.items.jane)).outcome_note).toMatch(/: Google's second paragraph says the review stays\.$/);

    const forged = await receive({ from: "someone@lookalike.example", ...removedFor("1-2345678901234") });
    expect(forged.email?.google_sender).toBe(false);
    await expectSqlState(
      as(w.ops, "select public.confirm_google_report_email($1, $2::uuid[], 'removed', null)", [forged.email!.id, [w.items.bob]]),
      "22023",
    );
  });

  it("needs a match first", async () => {
    const { email } = await receive({ subject: "Review update", text: "We've removed the review." });
    expect(email?.matched_order_id).toBeNull();
    await expectSqlState(as(w.ops, "select public.confirm_google_report_email($1, $2::uuid[], 'removed', null)", [email!.id, [w.items.jane]]), "23514");
  });
});

describe("assigning, dismissing and saving the reference", () => {
  it("assigns an unmatched email to a report of an open order", async () => {
    const { email } = await receive({ subject: "Review update", text: "We've removed the review." });
    await expectSqlState(as(w.analyst, "select public.assign_google_report_email($1, $2)", [email!.id, w.reports.b1]), "42501");
    await expectSqlState(as(w.ops, "select public.assign_google_report_email($1, gen_random_uuid())", [email!.id]), "P0002");
    await as(w.sales, "select public.assign_google_report_email($1, $2)", [email!.id, w.reports.b1]);
    const after = (await w.db.query<EmailRow>("select * from public.google_report_emails where id = $1", [email!.id])).rows[0]!;
    expect(after).toMatchObject({ matched_report_id: w.reports.b1, matched_order_id: w.orderB, match_method: "staff", match_note: null });
    expect((await events("google_email.changed")).map((e) => e.metadata)).toEqual([{ change: "assigned", status: "pending", order_id: w.orderB }]);
    await as(w.ops, "select public.confirm_google_report_email($1, $2::uuid[], 'removed', null)", [email!.id, [w.items.dan]]);
    expect((await itemRow(w.items.dan)).status).toBe("removed");
  });

  it("refuses a report of an order that is no longer open", async () => {
    await as(w.owner, "select public.record_review_outcome($1, 'stays_online', 'google_decision', 'Google kept the review.')", [w.items.dan]);
    expect((await w.db.query("select status from public.review_orders where id = $1", [w.orderB])).rows[0]).toEqual({ status: "completed" });
    const { email } = await receive({ subject: "Review update", text: "We received your request." });
    await expectSqlState(as(w.ops, "select public.assign_google_report_email($1, $2)", [email!.id, w.reports.b1]), "23514");
  });

  it("dismisses with a reason, and nothing changes after", async () => {
    const { email } = await receive(removedFor("1-2345678901234"));
    await expectSqlState(as(w.ops, "select public.dismiss_google_report_email($1, 'no')", [email!.id]), "22023");
    await expectSqlState(as(w.analyst, "select public.dismiss_google_report_email($1, 'Duplicate email')", [email!.id]), "42501");
    await as(w.ops, "select public.dismiss_google_report_email($1, 'Duplicate of the earlier email')", [email!.id]);
    const after = (await w.db.query<EmailRow>("select * from public.google_report_emails where id = $1", [email!.id])).rows[0]!;
    expect(after).toMatchObject({ status: "dismissed", decided_by: w.ops, decision_note: "Duplicate of the earlier email" });
    expect((await itemRow(w.items.jane)).status).toBe("reported");
    await expectSqlState(as(w.ops, "select public.dismiss_google_report_email($1, 'Again please')", [email!.id]), "23514");
    await expectSqlState(as(w.ops, "select public.confirm_google_report_email($1, $2::uuid[], 'removed', null)", [email!.id, [w.items.jane]]), "23514");
  });

  it("saves a reference from the email on its report, so later emails match by it", async () => {
    const { email } = await receive({
      subject: "We received your request",
      text: "We've received your request.\nReference number: 7-9876543210987\nBusiness: Smith Electrical\nReviewer: Dan W.",
    });
    expect(email).toMatchObject({ matched_report_id: w.reports.b1, match_method: "business_reviewer", references: ["7-9876543210987"] });
    await expectSqlState(as(w.ops, "select public.save_google_reference_from_email($1, '1-1111111111111')", [email!.id]), "22023");
    await expectSqlState(as(w.sales, "select public.save_google_reference_from_email($1, '7-9876543210987')", [email!.id]), "42501");
    await as(w.ops, "select public.save_google_reference_from_email($1, ' 7-9876543210987 ')", [email!.id]);
    expect((await w.db.query("select google_reference from public.google_reports where id = $1", [w.reports.b1])).rows[0]).toEqual({
      google_reference: "7-9876543210987",
    });
    expect((await events("google_email.changed")).map((e) => e.metadata.change)).toEqual(["reference_saved"]);
    const audit = await w.db.query("select 1 from public.audit_logs where action = 'order.report_reference_set' and organisation_id = $1", [w.orgId]);
    expect(audit.rows.length).toBe(1);
    await expectSqlState(as(w.ops, "select public.save_google_reference_from_email($1, '7-9876543210987')", [email!.id]), "23514");
    const later = await receive(removedFor("7-9876543210987"));
    expect(later.email).toMatchObject({ matched_report_id: w.reports.b1, match_method: "reference" });
  });
});

describe("access and events", () => {
  it("lets members who read orders see Google's emails, and no one else", async () => {
    await receive(removedFor("1-2345678901234"));
    expect((await rows(w.analyst, "select id from public.google_report_emails")).length).toBe(1);
    expect(await rows(w.viewer, "select id from public.google_report_emails")).toEqual([]);
    const other = await createOrgWithOwner(w.db, "other@else.example", "Other Co");
    expect(await rows(other.userId, "select id from public.google_report_emails")).toEqual([]);
    await expectSqlState(asUser(w.db, other.userId, (tx) => tx.query("select public.get_google_report_emails($1)", [w.orgId])), "42501");
    await expectSqlState(as(w.viewer, "select public.get_google_report_emails($1)", [w.orgId]), "42501");
    // The setup (with Gmail's code and link) is for email.settings only.
    expect((await rows(w.owner, "select inbound_address from public.google_email_settings")).length).toBe(1);
    expect(await rows(w.ops, "select inbound_address from public.google_email_settings")).toEqual([]);
    // Nobody writes the tables directly.
    await expectSqlState(as(w.owner, "update public.google_report_emails set status = 'confirmed'"), "42501");
    await expectSqlState(as(w.owner, "delete from public.google_email_settings"), "42501");
  });

  it("publishes google_email.received with catalogued metadata, broadcast without it", async () => {
    const { email } = await receive(removedFor("1-2345678901234"));
    const received = await events("google_email.received");
    expect(received).toEqual([
      { entity_id: email!.id, metadata: { kind: "removed", status: "pending", matched: true, match_method: "reference", order_id: w.orderA } },
    ]);
    expect(EVENT_CATALOG["google_email.received"].metadata.safeParse(received[0]!.metadata).success).toBe(true);
    const broadcast = await w.db.query<{ payload: Record<string, unknown> }>(
      "select payload from realtime.messages where topic = $1 and payload ->> 'event_type' = 'google_email.received'",
      [`org:${w.orgId}:events`],
    );
    expect(broadcast.rows.length).toBe(1);
    expect(broadcast.rows[0]!.payload).toMatchObject({ entity_type: "google_report_email", entity_id: email!.id });
    expect(broadcast.rows[0]!.payload).not.toHaveProperty("metadata");
  });
});
