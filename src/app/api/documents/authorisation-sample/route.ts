import { fetchCompanyProfile } from "@/lib/data/orders";
import { sampleAuthorisationSnapshot } from "@/lib/documents/authorisation";
import { renderAuthorisationPdf } from "@/lib/documents/authorisation-pdf";
import { companyProfileSchema, fieldErrors } from "@/lib/validation/schemas";
import { createClient } from "@/lib/supabase/server";
import { getSession } from "@/server/auth/session";

/**
 * A sample letter of authorisation with the company details as typed (not yet
 * saved): made-up order details, marked as a sample. Nothing is stored.
 * Anyone who may see the company details (orders.read) may preview them.
 */

const NO_STORE = { "cache-control": "private, no-store" };
const inputSchema = companyProfileSchema.omit({ organisationId: true });

export async function POST(request: Request): Promise<Response> {
  const session = await getSession();
  if (!session?.active) return Response.json({ error: "Sign in to preview the letter." }, { status: 401, headers: NO_STORE });
  const body: unknown = await request.json().catch(() => null);
  const parsed = inputSchema.safeParse(body);
  if (!parsed.success) {
    return Response.json({ error: "Check the highlighted fields.", fieldErrors: fieldErrors(parsed.error) }, { status: 422, headers: NO_STORE });
  }
  const v = parsed.data;

  let company;
  try {
    company = await fetchCompanyProfile(await createClient(), session.active.organisation_id);
  } catch {
    return Response.json({ error: "You cannot see the company details." }, { status: 403, headers: NO_STORE });
  }
  const snapshot = sampleAuthorisationSnapshot(
    {
      brand_name: v.brandName || company.fallback.brand_name,
      legal_name: v.legalName || company.fallback.legal_name,
      abn: v.abn || company.fallback.abn,
      address: v.address || null,
      email: v.email || null,
      phone: v.phone || null,
      website: v.website || null,
    },
    company.timezone,
  );
  const { bytes, fileName } = await renderAuthorisationPdf(snapshot);
  return new Response(new Uint8Array(bytes), {
    headers: {
      ...NO_STORE,
      "content-type": "application/pdf",
      "content-length": String(bytes.byteLength),
      "content-disposition": `inline; filename="${fileName}"`,
      "x-content-type-options": "nosniff",
    },
  });
}
