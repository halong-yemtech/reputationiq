/**
 * Fixtures for the Google report email tests: an organisation with staff of each role, a sending
 * identity, the test inbox and the Google inbound address; two accepted orders whose approved reviews
 * are reported to Google (one part with a reference typed as a person would, "Case 1-234…"); and a
 * conversation whose contact is Google's own sender, which Google's emails must never touch.
 * Businesses, orders and their reviews are inserted directly (they are inputs); approving and
 * reporting go through the real RPCs, and inbound email through ingest_email_event.
 */
import { addMember, asService, asUser, createOrgWithOwner, createTestDatabase, createUser, resumeAllControls, type Db } from "./harness";

export const GOOGLE_ADDRESS = "google-reports@inbound.riq.example";
export const IDENTITY_ADDRESS = "hello@riq.example";
export const TEST_INBOX = "owner-inbox@owner.example";
export const GBP = "businessprofile-noreply@google.com";
export const POLICY = "potential_fake_engagement";

export interface GoogleWorld {
  db: Db;
  orgId: string;
  owner: string;
  ops: string;
  sales: string;
  analyst: string;
  viewer: string;
  orderA: string;
  orderB: string;
  items: { jane: string; bob: string; cara: string; dan: string };
  reports: { a1: string; a2: string; b1: string };
  conversation: string;
}

export async function createGoogleWorld(): Promise<GoogleWorld> {
  const db = await createTestDatabase();
  const { userId: owner, orgId } = await createOrgWithOwner(db, "owner@riq.example", "Google Co");
  await resumeAllControls(db, orgId);
  const member = async (email: string, role: string) => {
    const id = await createUser(db, email);
    await addMember(db, orgId, id, role);
    return id;
  };
  const [ops, sales, analyst, viewer] = [
    await member("ops@riq.example", "operations"),
    await member("sales@riq.example", "sales"),
    await member("analyst@riq.example", "analyst"),
    await member("viewer@riq.example", "viewer"),
  ];
  const run = (sql: string, params: unknown[] = []) => asUser(db, owner, (tx) => tx.query<{ v: unknown }>(sql, params)).then((r) => r.rows[0]?.v);
  const identity = (await run("select public.upsert_sending_identity($1, null, $2::jsonb) as v", [
    orgId,
    JSON.stringify({
      label: "Hello", from_name: "Alex", from_address: IDENTITY_ADDRESS, reply_domain: "reply.riq.example",
      provider_key: "simulated", company_name: "Google Co", postal_address: "1 Example Street, Perth WA 6000",
    }),
  ])) as string;
  await run("select public.set_sending_identity_status($1, 'approved', null)", [identity]);
  await run("select public.set_test_inbox($1, $2, false, 'Test inbox for Google email tests')", [orgId, TEST_INBOX]);
  await run("select public.set_google_inbound_address($1, $2)", [orgId, GOOGLE_ADDRESS.toUpperCase()]);

  const business = async (name: string) =>
    (
      await db.query<{ id: string }>(
        `insert into public.businesses (organisation_id, display_name, normalised_name, state, source)
         values ($1, $2, private.normalise_business_name($2), 'WA', 'manual') returning id`,
        [orgId, name],
      )
    ).rows[0]!.id;
  let number = 0;
  const order = async (businessId: string, authors: string[]) => {
    number += 1;
    const o = await db.query<{ id: string }>(
      `insert into public.review_orders (organisation_id, order_number, business_id, contact_name, contact_email, authority_confirmed,
         pricing_version_id, unit_price_cents, gst_rate_bps, item_count, idempotency_key, order_label, status_token)
       values ($1, $2, $3, 'Pat Owner', 'pat@customer.example', true,
               (select id from public.pricing_versions where organisation_id = $1 and status = 'active' limit 1), 19900, 1000, $4,
               gen_random_uuid(), $5, replace(gen_random_uuid()::text, '-', ''))
       returning id`,
      [orgId, number, businessId, authors.length, `ORD2026-${String(number).padStart(3, "0")}`],
    );
    const ids: string[] = [];
    for (const [i, author] of authors.entries()) {
      const item = await db.query<{ id: string }>(
        `insert into public.review_order_items (organisation_id, order_id, provider_review_id, rating, published_at, author_label, flagged)
         values ($1, $2, $3, 1, now() - make_interval(days => $4), $5, true) returning id`,
        [orgId, o.rows[0]!.id, `review-${number}-${i}`, 10 + i, author],
      );
      ids.push(item.rows[0]!.id);
      await run("select public.decide_order_item($1, 'approve', $2, null)", [item.rows[0]!.id, POLICY]);
    }
    return { id: o.rows[0]!.id, items: ids };
  };
  const report = async (orderId: string, itemIds: string[], reference: string | null) =>
    ((await run("select public.record_google_report($1, $2::uuid[], 'business_profile', $3, null) as v", [orderId, itemIds, reference])) as {
      report_id: string;
    }).report_id;

  const a = await order(await business("Joe's Plumbing Pty Ltd"), ["Jane D.", "Bob K.", "Cara P."]);
  const b = await order(await business("Smith Electrical"), ["Dan W."]);
  const a1 = await report(a.id, [a.items[0]!, a.items[1]!], "Case 1-2345678901234");
  const a2 = await report(a.id, [a.items[2]!], null);
  const b1 = await report(b.id, [b.items[0]!], null);

  // A conversation whose contact is Google's own sender, with a reply alias: a Google email must never touch it.
  const conversation = await db.query<{ id: string }>(
    `insert into public.conversations (organisation_id, business_id, contact_address, reply_token)
     values ($1, (select business_id from public.review_orders where id = $2), $3, repeat('ab', 16)) returning id`,
    [orgId, a.id, GBP],
  );

  return {
    db, orgId, owner, ops, sales, analyst, viewer,
    orderA: a.id, orderB: b.id,
    items: { jane: a.items[0]!, bob: a.items[1]!, cara: a.items[2]!, dan: b.items[0]! },
    reports: { a1, a2, b1 },
    conversation: conversation.rows[0]!.id,
  };
}

export interface GoogleMail {
  to?: string[];
  from?: string;
  subject: string;
  text: string;
  messageId?: string;
  inReplyTo?: string;
}

let seq = 0;

/** Stores an inbound email as the webhook does; returns ingest_email_event's answer. */
export async function ingestGoogleEmail(db: Db, mail: GoogleMail) {
  seq += 1;
  const r = await asService(db, (tx) =>
    tx.query<{ r: { stored: boolean; inbound_id?: string; reason?: string; duplicate?: boolean } }>(
      "select public.ingest_email_event('mailersend', $1::jsonb, false) as r",
      [
        JSON.stringify({
          type: "inbound",
          event_id: `inbound-${seq}`,
          message: {
            message_id: mail.messageId ?? `<google-${seq}@mail.gmail.com>`,
            in_reply_to: mail.inReplyTo ?? null,
            references: [],
            from_address: mail.from ?? GBP,
            from_name: "Google Business Profile",
            to: mail.to ?? ["owner@gmail.example", GOOGLE_ADDRESS],
            subject: mail.subject,
            text: mail.text,
            auto_submitted: false,
            attachments: [],
          },
        }),
      ],
    ),
  );
  return r.rows[0]!.r;
}
