import { redirect } from "next/navigation";
import { can, getSession } from "@/server/auth/session";

/** Home: today's work for members who see orders, otherwise the control centre. */
export default async function Home() {
  const session = await getSession();
  redirect(can(session?.active, "orders.read") ? "/today" : "/automation");
}
