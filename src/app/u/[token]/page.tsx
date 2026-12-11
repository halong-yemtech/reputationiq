import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { verifyUnsubscribeToken } from "@/lib/email/unsubscribe-token";
import { createAdminClient } from "@/lib/supabase/admin";

export const metadata: Metadata = { title: "Unsubscribe", robots: { index: false, follow: false } };
export const dynamic = "force-dynamic";

const targetSchema = z.object({ masked_address: z.string(), sender: z.string(), already_unsubscribed: z.boolean() }).nullable();

/**
 * Public unsubscribe page (no sign-in). Opening the link only shows the
 * page; one button press unsubscribes, so link scanners cannot unsubscribe
 * people by visiting the URL.
 */
export default async function UnsubscribePage(props: PageProps<"/u/[token]">) {
  const { token } = await props.params;
  const search = await props.searchParams;
  const payload = verifyUnsubscribeToken(process.env.UNSUBSCRIBE_TOKEN_SECRET ?? "", token);

  async function unsubscribe() {
    "use server";
    const p = verifyUnsubscribeToken(process.env.UNSUBSCRIBE_TOKEN_SECRET ?? "", token);
    if (!p) redirect(`/u/${token}?done=invalid`);
    const { error } = await createAdminClient().rpc("process_unsubscribe", {
      p_organisation_id: p.organisationId,
      p_contact_id: p.contactId,
      p_message_id: p.messageId,
      p_channel: "link",
    });
    redirect(`/u/${token}?done=${error ? "error" : "ok"}`);
  }

  let target: z.infer<typeof targetSchema> = null;
  if (payload) {
    const { data } = await createAdminClient().rpc("get_unsubscribe_target", {
      p_organisation_id: payload.organisationId,
      p_contact_id: payload.contactId,
    });
    target = targetSchema.safeParse(data).data ?? null;
  }
  const done = typeof search.done === "string" ? search.done : null;

  return (
    <main className="flex min-h-svh items-center justify-center bg-surface-100 p-6">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle>Unsubscribe</CardTitle>
          <CardDescription>
            {target ? `Stop emails from ${target.sender} to ${target.masked_address}.` : "This link is not valid or has expired."}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4 text-sm">
          {done === "ok" || (target?.already_unsubscribed && done !== "error") ? (
            <p role="status">You are unsubscribed. You will not receive further marketing emails from us at this address.</p>
          ) : done === "error" ? (
            <p role="alert" className="text-destructive">
              Something went wrong. Please try again, or reply to the email with the word &ldquo;unsubscribe&rdquo;.
            </p>
          ) : target ? (
            <form action={unsubscribe}>
              <Button type="submit" className="w-full">
                Unsubscribe
              </Button>
            </form>
          ) : (
            <p>You can also reply to the email with the word &ldquo;unsubscribe&rdquo; and we will stop.</p>
          )}
        </CardContent>
      </Card>
    </main>
  );
}
