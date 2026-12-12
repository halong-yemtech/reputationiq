import { redirect } from "next/navigation";
import { can, getSession } from "@/server/auth/session";

/** Home: the executive dashboard for members who can read analytics, otherwise the control centre. */
export default async function Home() {
  const session = await getSession();
  redirect(can(session?.active, "analytics.read") ? "/dashboard" : "/automation");
}
