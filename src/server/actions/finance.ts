"use server";

import { createHash } from "node:crypto";
import { refresh } from "next/cache";
import { z } from "zod";
import { fail, type ActionResult } from "@/lib/errors/action-result";
import { MAX_STATEMENT_BYTES, parseStatement } from "@/lib/finance/statement-csv";
import { audToCents } from "@/lib/money";
import {
  bankingDecisionSchema,
  bankingProposalSchema,
  createOrderInvoiceSchema,
  fieldErrors,
  invoiceActionSchema,
  manualPaymentSchema,
  resolveTransactionSchema,
  statementRowSchema,
} from "@/lib/validation/schemas";
import { getSession } from "@/server/auth/session";
import { callAsUser } from "./rpc";

/*
 * Finance (FINANCIAL_LOGIC.md). Bank details change by maker-checker with MFA,
 * invoices are issued from approved agreements and verified outcomes, and
 * payments are recorded only from bank statement lines: never from a
 * customer's email. The database enforces all of it; these actions validate
 * input and translate results.
 */

const done = <T>(result: ActionResult<T>) => {
  if (result.ok) refresh();
  return result;
};

const invalid = (error: Parameters<typeof fieldErrors>[0]) => fail("Check the highlighted fields.", fieldErrors(error));

async function activeOrganisationId(): Promise<string | null> {
  return (await getSession())?.active?.organisation_id ?? null;
}

export async function proposeBankingDetails(input: unknown): Promise<ActionResult<string>> {
  const parsed = bankingProposalSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const orgId = await activeOrganisationId();
  if (!orgId) return fail("Your session has expired. Please sign in again.");
  const v = parsed.data;
  return done(
    await callAsUser<string>("propose_banking_details", {
      p_organisation_id: orgId,
      p_details: {
        bank_name: v.bankName,
        account_name: v.accountName,
        bsb: v.bsb,
        account_number: v.accountNumber,
        business_name: v.businessName,
        abn: v.abn,
        business_address: v.businessAddress,
        payment_instructions: v.paymentInstructions,
        default_payment_terms_days: v.paymentTermsDays,
      },
      p_reason: v.reason,
    }),
  );
}

export async function decideBankingDetails(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = bankingDecisionSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const v = parsed.data;
  return done(await callAsUser("decide_banking_details", { p_id: v.id, p_decision: v.decision, p_note: v.note || null }));
}

/** Invoices an order's removed reviews that have no invoice yet; issued at once when bank details are active. */
export async function createOrderInvoice(input: unknown): Promise<ActionResult<{ invoice_id: string; issued: boolean }>> {
  const parsed = createOrderInvoiceSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  return done(await callAsUser<{ invoice_id: string; issued: boolean }>("create_order_invoice", { p_order_id: parsed.data.orderId }));
}

export async function updateInvoice(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = invoiceActionSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const v = parsed.data;
  return done(await callAsUser("update_invoice", { p_invoice_id: v.invoiceId, p_action: v.action, p_reason: v.reason || null }));
}

export async function recordManualPayment(input: unknown): Promise<ActionResult<string>> {
  const parsed = manualPaymentSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const v = parsed.data;
  return done(
    await callAsUser<string>("record_manual_payment", {
      p_invoice_id: v.invoiceId,
      p_amount_cents: audToCents(v.amount),
      p_date: v.date,
      p_evidence_reference: v.evidenceReference,
      p_note: v.note || null,
    }),
  );
}

export async function resolveBankTransaction(input: unknown): Promise<ActionResult<unknown>> {
  const parsed = resolveTransactionSchema.safeParse(input);
  if (!parsed.success) return invalid(parsed.error);
  const v = parsed.data;
  let amount: number | null = null;
  if (v.action === "allocate" && v.amount) {
    const cents = audToCents(v.amount.replace(/^-/, ""));
    amount = cents === null ? null : v.amount.startsWith("-") ? -cents : cents;
  }
  return done(
    await callAsUser("resolve_bank_transaction", {
      p_transaction_id: v.transactionId,
      p_action: v.action,
      p_invoice_id: v.invoiceId || null,
      p_amount_cents: amount,
      p_note: v.note || null,
    }),
  );
}

const importInputSchema = z.object({ fileName: z.string().trim().min(1).max(200), text: z.string().min(1).max(MAX_STATEMENT_BYTES) });

export interface ImportSummary {
  import_id: string;
  rows: number;
  imported: number;
  duplicates: number;
  skipped: number;
}

/**
 * Parses the statement on the server (the browser's preview is a convenience,
 * not trusted), fingerprints the file and hands the rows to the database,
 * which de-duplicates them and queues reconciliation.
 */
export async function importBankStatement(input: unknown): Promise<ActionResult<ImportSummary>> {
  const parsedInput = importInputSchema.safeParse(input);
  if (!parsedInput.success) return fail(`Choose a CSV file under ${Math.floor(MAX_STATEMENT_BYTES / 1000)} KB.`);
  const orgId = await activeOrganisationId();
  if (!orgId) return fail("Your session has expired. Please sign in again.");
  const statement = parseStatement(parsedInput.data.text);
  if (!statement.ok) return fail(statement.error);
  const rows = z.array(statementRowSchema).safeParse(statement.rows);
  if (!rows.success) return fail("Some rows could not be read. Check the dates and amounts.");
  const sha256 = createHash("sha256").update(parsedInput.data.text, "utf8").digest("hex");
  const result = await callAsUser<{ import_id: string; rows: number; imported: number; duplicates: number }>("import_bank_statement", {
    p_organisation_id: orgId,
    p_file_name: parsedInput.data.fileName,
    p_file_sha256: sha256,
    p_rows: rows.data,
  });
  if (!result.ok) return result;
  refresh();
  return { ...result, data: { ...result.data, skipped: statement.skipped } };
}
