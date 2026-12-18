import { describe, expect, it } from "vitest";
import {
  extractHints,
  extractReferences,
  forwardedFromGoogle,
  GMAIL_FILTER_QUERY,
  isAboutReviews,
  isForwardingConfirmation,
  isGoogleAddress,
  normaliseGoogleReference,
  parseForwardingConfirmation,
  parseGoogleReportEmail,
  readKind,
  recogniseGoogleEmail,
  suggestedOutcome,
} from "@/lib/google/report-email";

/*
 * Google's emails about review reports (owner decisions of 2026-12-17). The
 * samples follow the wording of Google Business Profile support, the reviews
 * management tool, Maps reports and legal removal requests. Reading must be
 * conservative: anything ambiguous is `unknown`, because a person confirms.
 */

const RECEIVED = {
  subject: "Your review removal request has been received",
  text: `Hi,

Thanks for your request. We've received your request to remove reviews from the Business Profile for "Joe's Plumbing".

Case ID: 1-2345678901234

We'll review your request and email you with an update. This can take a few days.

Thanks,
The Google Business Profile Team`,
};

const IN_REVIEW = {
  subject: "Update on your review removal request (Case ID 1-2345678901234)",
  text: `Hello,

Your request is under review. Our specialists are checking the reported content against our policies.
If the review violates our policies, we'll take it down and let you know.

The Google Business Profile Team`,
};

const NEEDS_INFO = {
  subject: "Action needed: your request [1-2345678901234]",
  text: `Hello,

We need more information to process your request. Please reply to this email with the link to the review
and explain which policy you believe it violates.

Thanks,
Google Business Profile Support`,
};

const REMOVED = {
  subject: "Your review removal request: Case ID 1-2345678901234",
  text: `Hello,

Thanks for contacting Google Business Profile support. After reviewing the content you reported,
we've removed the review because it goes against our policy on conflicts of interest.

Business: Joe's Plumbing
Review by: Jane D.

It may take a few days for the change to show on Google Maps and Search.`,
};

const REMOVED_MAPS = {
  subject: "Your report on Google Maps",
  text: "Thanks for reporting a review on Google Maps. The review you reported has been removed for violating our policies.\n\nReference number: 7-9876543210987",
};

const NOT_REMOVED = {
  subject: "Update on your review removal request",
  text: `Hi there,

We carefully looked at the review you reported for "Joe's Plumbing". After our evaluation, we determined that
the review doesn't violate our policies, so it won't be removed.

Reference number: GBP-554433

If you think we made a mistake, you can appeal this decision once.`,
};

const NOT_REMOVED_LEGAL = {
  subject: "Your Google legal removal request [#12345678]",
  text: "Hello,\n\nThank you for your report. After review, we have decided not to remove the content at this time.\n\nRegards,\nThe Google Team",
};

const UNABLE = {
  subject: "Re: [1-1122334455667] Reported review",
  text: "We were unable to remove the review, as it is not in violation of our content policies.",
};

describe("isGoogleAddress", () => {
  it("accepts google.com and its subdomains only", () => {
    expect(isGoogleAddress("noreply-maps-reviews@google.com")).toBe(true);
    expect(isGoogleAddress(" BusinessProfile-NoReply@Business.Google.com ")).toBe(true);
    expect(isGoogleAddress("owner@gmail.com")).toBe(false);
    expect(isGoogleAddress("someone@googlemail.com")).toBe(false);
    expect(isGoogleAddress("support@evilgoogle.com")).toBe(false);
    expect(isGoogleAddress("support@google.com.evil.io")).toBe(false);
    expect(isGoogleAddress(null)).toBe(false);
  });
});

describe("references", () => {
  it("finds labelled case, reference and request ids, and bare case ids", () => {
    expect(extractReferences("Case ID: [9-0123000034567]")).toEqual(["9-0123000034567"]);
    expect(extractReferences("Your case number 7-1234567890123 is open.")).toEqual(["7-1234567890123"]);
    expect(extractReferences("Reference number: ABC-123-456")).toEqual(["ABC-123-456"]);
    expect(extractReferences("Request ID: 4455667788")).toEqual(["4455667788"]);
    expect(extractReferences("Case #12345678 was updated")).toEqual(["12345678"]);
    expect(extractReferences("Your Google legal removal request [#12345678]")).toEqual(["12345678"]);
    expect(extractReferences("about 1-2345678901234 (see below)")).toEqual(["1-2345678901234"]);
  });

  it("normalises and deduplicates", () => {
    expect(extractReferences("Case ID: 1-2345678901234. Your case id 1-2345678901234 again. Case ID: abc-1234-x")).toEqual([
      "1-2345678901234",
      "ABC-1234-X",
    ]);
    expect(normaliseGoogleReference(" [#1-23 45] ")).toBe("1-2345");
    // A label typed with the reference is not part of it; a reference that starts with letters keeps them.
    expect(normaliseGoogleReference("Case 1-2345678901234")).toBe("1-2345678901234");
    expect(normaliseGoogleReference("Case ID: 1-2345678901234")).toBe("1-2345678901234");
    expect(normaliseGoogleReference("ref-12345")).toBe("REF-12345");
    expect(normaliseGoogleReference("GBP-554433")).toBe("GBP-554433");
  });

  it("ignores words after a label and numbers without one", () => {
    expect(extractReferences("Please request removal of the review. In this case, the review stays.")).toEqual([]);
    expect(extractReferences("Call us on 1800 123 456 or reply by 2026-12-17.")).toEqual([]);
    expect(extractReferences("case-by-case decisions")).toEqual([]);
  });
});

describe("what Google says", () => {
  it.each([
    ["received", RECEIVED],
    ["in_review", IN_REVIEW],
    ["needs_info", NEEDS_INFO],
    ["removed", REMOVED],
    ["removed", REMOVED_MAPS],
    ["not_removed", NOT_REMOVED],
    ["not_removed", NOT_REMOVED_LEGAL],
    ["not_removed", UNABLE],
  ] as const)("reads %s", (kind, email) => {
    const parsed = parseGoogleReportEmail(email);
    expect(parsed.kind).toBe(kind);
    expect(parsed.reasons.length).toBeGreaterThan(0);
  });

  it("reads an email that only has HTML", () => {
    const parsed = parseGoogleReportEmail({ subject: "Update", text: null, html: "<p>The review you reported has been <b>removed</b>.</p>" });
    expect(parsed.kind).toBe("removed");
  });

  it("suggests the outcome only for a decision", () => {
    expect(suggestedOutcome("removed")).toBe("removed");
    expect(suggestedOutcome("not_removed")).toBe("stays_online");
    for (const kind of ["received", "in_review", "needs_info", "unknown"] as const) expect(suggestedOutcome(kind)).toBeNull();
  });
});

describe("ambiguous emails are unknown", () => {
  it("both removed and kept", () => {
    const r = readKind(
      "Update on your request",
      "We removed one of the reviews you reported. The other review doesn't violate our policies and will stay up.",
    );
    expect(r.kind).toBe("unknown");
    expect(r.reasons[0]).toMatch(/both removed and kept/);
  });

  it("a decision with a request for information", () => {
    expect(readKind("Update", "We've removed the first review. We need more information about the second one.").kind).toBe("unknown");
  });

  it("no English status (another language)", () => {
    expect(readKind("Mise à jour de votre demande", "Nous avons supprimé l'avis signalé. Merci.").kind).toBe("unknown");
  });

  it("general policy text is not a decision", () => {
    const r = readKind(
      "About reviews on Google",
      "Reviews won't be removed just because they are negative. Reviews that don't violate our policies stay up.",
    );
    expect(r.kind).toBe("unknown");
  });

  it("a conditional is not a decision", () => {
    const r = readKind(
      "Thanks for your report",
      "Thanks for your report. We'll email you once the review has been removed. If we've removed the review, it will no longer appear on Maps.",
    );
    expect(r.kind).toBe("received");
  });

  it("the reviewer's own words are not Google's decision", () => {
    const parsed = parseGoogleReportEmail({
      subject: "Your request",
      text: 'Reported review:\n"This plumber is a scam and this review won\'t be removed no matter what you do"\n\nThe request is being reviewed.',
    });
    expect(parsed.kind).toBe("in_review");
    expect(parsed.hints.review_text).toMatch(/This plumber is a scam/);
  });

  it("an empty email", () => {
    expect(parseGoogleReportEmail({ subject: null, text: null }).kind).toBe("unknown");
  });
});

describe("hints", () => {
  it("names the business and reviewer when the email does", () => {
    expect(extractHints(REMOVED.text)).toMatchObject({ business_name: "Joe's Plumbing", reviewer_name: "Jane D." });
    expect(extractHints(RECEIVED.text).business_name).toBe("Joe's Plumbing");
    expect(extractHints("We looked at the review by Mary Smith on your profile.").reviewer_name).toBe("Mary Smith");
    expect(extractHints("Reviewer name: Sam O'Neil\nReview text: Terrible service, never again.")).toMatchObject({
      reviewer_name: "Sam O'Neil",
      review_text: "Terrible service, never again.",
    });
  });

  it("names nothing when the email does not", () => {
    expect(extractHints(NEEDS_INFO.text)).toEqual({ business_name: null, reviewer_name: null, review_text: null });
  });
});

describe("recognition", () => {
  const base = { route: "reply" as const, conversationId: null, fromAddress: "businessprofile-noreply@google.com", subject: "Update", text: "" };

  it("takes everything sent to the Google inbound address", () => {
    expect(recogniseGoogleEmail({ ...base, route: "google", fromAddress: "owner@gmail.com", text: "FYI" })).toBe("report");
  });

  it("takes an email in no conversation from a Google address about a review", () => {
    expect(recogniseGoogleEmail({ ...base, text: "The review you reported has been removed." })).toBe("report");
    expect(isAboutReviews("Your report", "review")).toBe(true);
  });

  it("leaves replies, non-Google senders and Google email about other things on the reply path", () => {
    const conversationId = "6a1c2c8e-1d2b-4b39-9d77-0d2b1b7e4c10";
    expect(recogniseGoogleEmail({ ...base, conversationId, matchMethod: "in_reply_to", text: "the review" })).toBeNull();
    // A conversation found by the sender alone is not a reply in a thread.
    expect(recogniseGoogleEmail({ ...base, conversationId, matchMethod: "sender", text: "the review" })).toBe("report");
    expect(recogniseGoogleEmail({ ...base, fromAddress: "owner@lead.example", text: "about the review" })).toBeNull();
    expect(recogniseGoogleEmail({ ...base, subject: "Security alert", text: "New sign-in to your account" })).toBeNull();
    expect(recogniseGoogleEmail({ ...base, fromAddress: "someone@googlemail.com", text: "my review" })).toBeNull();
  });

  it("recognises Gmail's forwarding confirmation", () => {
    const subject = "(#123456789) Gmail Forwarding Confirmation - Receive Mail from owner@gmail.com";
    expect(isForwardingConfirmation("forwarding-noreply@google.com", subject)).toBe(true);
    expect(isForwardingConfirmation("someone@google.com", subject)).toBe(false);
    expect(recogniseGoogleEmail({ ...base, route: "google", fromAddress: "forwarding-noreply@google.com", subject })).toBe("setup");
    expect(recogniseGoogleEmail({ ...base, fromAddress: "forwarding-noreply@google.com", subject })).toBe("setup");
  });
});

describe("Gmail's forwarding confirmation", () => {
  const confirmation = {
    subject: "(#123456789) Gmail Forwarding Confirmation - Receive Mail from owner@gmail.com",
    text: `owner@gmail.com has requested to automatically forward mail to your email
address abc123@inbound.mailersend.net.
Confirmation code: 123456789

To allow owner@gmail.com to automatically forward mail to your address,
please click the link below to confirm the request:

https://mail-settings.google.com/mail/vf-%5BANGjdJ_abc123%5D-xYz_987654321

If you click the link and it appears to be broken, please copy and paste it
into a new window. If you aren't able to access the link, you can send the
confirmation code 123456789 to owner@gmail.com.

Thanks for using Gmail!

If you accidentally clicked the link, but you do not want to allow owner@gmail.com to automatically
forward messages to your address, click this link to cancel this verification:
https://mail-settings.google.com/mail/uf-%5BANGjdJ_abc123%5D-xYz_987654321`,
  };

  it("reads the code, the confirm link (never the cancel link) and who asked", () => {
    expect(parseForwardingConfirmation(confirmation)).toMatchObject({
      type: "forwarding_confirmation",
      code: "123456789",
      link: "https://mail-settings.google.com/mail/vf-%5BANGjdJ_abc123%5D-xYz_987654321",
      requested_by: "owner@gmail.com",
    });
  });

  it("shows no link that is not on a Gmail settings host", () => {
    const parsed = parseForwardingConfirmation({
      subject: "Gmail Forwarding Confirmation",
      text: "Confirm: https://mail-settings.google.com.evil.io/mail/vf-abc and code 1234",
    });
    expect(parsed.link).toBeNull();
    expect(parsed.code).toBeNull();
  });
});

describe("forwarded by hand", () => {
  it("sees Google's From in a forwarded message", () => {
    const text = `Can you record this?

---------- Forwarded message ---------
From: Google Business Profile <businessprofile-noreply@google.com>
Date: Wed, 16 Dec 2026 at 09:12
Subject: Your review removal request

The review you reported has been removed.`;
    expect(forwardedFromGoogle(text)).toBe(true);
    expect(parseGoogleReportEmail({ subject: "Fwd: Your review removal request", text })).toMatchObject({
      kind: "removed",
      forwarded_from_google: true,
    });
  });

  it("needs a forwarded-message header", () => {
    expect(forwardedFromGoogle("From: noreply@google.com\nThe review has been removed.")).toBe(false);
    expect(forwardedFromGoogle("---------- Forwarded message ---------\nFrom: Someone <a@b.example>")).toBe(false);
  });
});

describe("the Gmail filter", () => {
  it("is a Gmail query for Google's review emails without routine notifications", () => {
    expect(GMAIL_FILTER_QUERY).toMatch(/^from:\(google\.com\)/);
    expect(GMAIL_FILTER_QUERY).toContain("(review OR reviews)");
    expect(GMAIL_FILTER_QUERY).toContain('-("new review"');
  });
});
