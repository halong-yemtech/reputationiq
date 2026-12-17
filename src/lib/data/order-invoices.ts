import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";
import { QueryError } from "@/lib/data/queries";
import { NO_INVOICES, OPEN_INVOICE_STATUSES, type OrderInvoices } from "@/lib/orders/stage";

const invoiceRowSchema = z.object({
  order_id: z.uuid(),
  status: z.string(),
  total_cents: z.coerce.number().int(),
  paid_cents: z.coerce.number().int().nullable(),
});

/** Each order's invoices in brief (drafts, open, paid, amounts), for the Orders page's stages. */
export async function fetchOrderInvoices(client: SupabaseClient, orgId: string): Promise<Map<string, OrderInvoices>> {
  const r = await client
    .from("invoices")
    .select("order_id, status, total_cents, paid_cents")
    .eq("organisation_id", orgId)
    .not("order_id", "is", null)
    .limit(5000);
  if (r.error) throw new QueryError("invoices", r.error.code, r.error.message);
  const open = new Set<string>(OPEN_INVOICE_STATUSES);
  const byOrder = new Map<string, OrderInvoices>();
  for (const row of z.array(invoiceRowSchema).parse(r.data)) {
    const s = byOrder.get(row.order_id) ?? { ...NO_INVOICES };
    const paid = row.paid_cents ?? 0;
    if (row.status === "draft") s.drafts += 1;
    else if (row.status === "paid") s.paid += 1;
    else if (open.has(row.status)) {
      s.open += 1;
      s.dueCents += Math.max(row.total_cents - paid, 0);
      if (row.status === "overdue") s.overdue = true;
    }
    s.paidCents += paid;
    byOrder.set(row.order_id, s);
  }
  return byOrder;
}
