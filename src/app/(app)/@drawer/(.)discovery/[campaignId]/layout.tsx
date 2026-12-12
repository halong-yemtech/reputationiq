import type { ReactNode } from "react";
import { RouteDrawer } from "@/components/app-shell/route-drawer";

export default function DrawerLayout({ children }: { children: ReactNode }) {
  return <RouteDrawer title="Discovery campaign">{children}</RouteDrawer>;
}
