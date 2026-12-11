import { fetchInvoice, QueryError } from "@/lib/data/queries";
import { renderInvoicePdf } from "@/lib/finance/invoice-pdf";
import { createClient } from "@/lib/supabase/server";
import { isUuid } from "@/lib/validation/schemas";

/**
 * Invoice PDF, generated on demand from the stored invoice and its frozen
 * bank snapshot. Runs as the signed-in user: get_invoice enforces
 * invoices.read and tenant isolation, so this route adds no access of its own.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(_request: Request, ctx: RouteContext<"/invoices/[invoiceId]/pdf">): Promise<Response> {
  const { invoiceId } = await ctx.params;
  if (!isUuid(invoiceId)) return new Response("Not found", { status: 404 });
  let detail;
  try {
    detail = await fetchInvoice(await createClient(), invoiceId);
  } catch (error) {
    if (error instanceof QueryError && (error.code === "P0002" || error.code === "42501")) return new Response("Not found", { status: 404 });
    throw error;
  }
  const bytes = renderInvoicePdf(detail);
  const name = (detail.invoice.number_label ?? `draft-${invoiceId.slice(0, 8)}`).replace(/[^A-Za-z0-9_-]/g, "");
  return new Response(bytes.buffer as ArrayBuffer, {
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `inline; filename="${name}.pdf"`,
      "cache-control": "private, no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
