import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { getSession } from "@/server/auth/session";

/**
 * An order's letter of authorisation (PDF), as it was stored. Row-level
 * security decides who may read it (orders.read); nothing is made here.
 */

const NO_STORE = { "cache-control": "private, no-store" };

const rowSchema = z.object({
  file_name: z.string().regex(/^[A-Za-z0-9._-]{1,120}\.pdf$/),
  sha256: z.string(),
  // PostgREST returns bytea as \x followed by hex.
  content: z.string().regex(/^\\x(?:[0-9a-f]{2})+$/),
});

export async function GET(request: Request, ctx: { params: Promise<{ orderId: string }> }): Promise<Response> {
  const { orderId } = await ctx.params;
  if (!z.uuid().safeParse(orderId).success) return new Response("Not found", { status: 404, headers: NO_STORE });
  const session = await getSession();
  if (!session) return new Response("Sign in to open this document.", { status: 401, headers: NO_STORE });

  const client = await createClient();
  const { data, error } = await client
    .from("order_documents")
    .select("file_name, sha256, content")
    .eq("order_id", orderId)
    .eq("kind", "authorisation")
    .maybeSingle();
  if (error) {
    console.error(JSON.stringify({ level: "error", message: "order document read failed", code: error.code, error: error.message }));
    return new Response("The document could not be read.", { status: 500, headers: NO_STORE });
  }
  const row = rowSchema.safeParse(data);
  if (!row.success) return new Response("Not found", { status: 404, headers: NO_STORE });

  const bytes = Buffer.from(row.data.content.slice(2), "hex");
  const download = new URL(request.url).searchParams.get("download") === "1";
  return new Response(new Uint8Array(bytes), {
    headers: {
      ...NO_STORE,
      "content-type": "application/pdf",
      "content-length": String(bytes.byteLength),
      "content-disposition": `${download ? "attachment" : "inline"}; filename="${row.data.file_name}"`,
      etag: `"${row.data.sha256}"`,
      "x-content-type-options": "nosniff",
    },
  });
}
