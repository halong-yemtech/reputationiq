import { cookies } from "next/headers";
import { Suspense } from "react";
import { AppSidebar, SIDEBAR_COOKIE } from "@/components/app-shell/app-sidebar";
import { CommandPalette } from "@/components/app-shell/command-palette";
import { ExecutionModeIndicator, LiveModeBar } from "@/components/app-shell/execution-mode";
import { MobileNavigation } from "@/components/app-shell/mobile-navigation";
import { NavigationProgress } from "@/components/app-shell/navigation-progress";
import { PageTabs } from "@/components/app-shell/page-tabs";
import { Breadcrumbs, ThemeToggle } from "@/components/app-shell/top-bar";
import { UserMenu } from "@/components/app-shell/user-menu";
import { liveSideEffectsFlag } from "@/lib/env/server";
import { resolveExecutionMode } from "@/lib/safety/live-mode";
import { OrderSignalsProvider } from "@/components/orders/order-signals";
import { fetchPendingGoogleEmailCount } from "@/lib/data/google-emails";
import { fetchNewOrderCount } from "@/lib/data/orders";
import { createClient } from "@/lib/supabase/server";
import { can, requireOrganisation } from "@/server/auth/session";

/**
 * App shell: the sidebar (search, every section and all its items), then a
 * top bar (breadcrumbs, execution mode, theme, account) and the current
 * item's pages as tabs above the page.
 * Layouts persist across navigations, so this renders once per visit.
 * Records (a business, an invoice, a campaign) open on their own page.
 */
export default async function AppLayout({ children }: LayoutProps<"/">) {
  const session = await requireOrganisation();
  const org = session.active;
  const decision = resolveExecutionMode(org.execution_mode, liveSideEffectsFlag());
  const collapsed = (await cookies()).get(SIDEBAR_COOKIE)?.value === "collapsed";
  // Orders waiting to be checked and Google emails waiting to be confirmed: the red counts in the
  // navigation, kept live on the client.
  const seesOrders = can(org, "orders.read");
  const client = seesOrders ? await createClient() : null;
  const [newOrders, googleEmails] = client
    ? await Promise.all([
        fetchNewOrderCount(client, org.organisation_id).catch(() => 0),
        fetchPendingGoogleEmailCount(client, org.organisation_id).catch(() => 0),
      ])
    : [0, 0];

  return (
    // Full window: the navy sidebar, white bars, and the page on the light canvas. The frame is
    // positioned and clips, so nothing can make the document taller than the window.
    <OrderSignalsProvider
      organisationId={org.organisation_id}
      enabled={seesOrders}
      initialCount={newOrders}
      initialGoogleCount={googleEmails}
      settingsEnabled={can(org, "email.settings")}
    >
    <div className="relative h-svh overflow-hidden bg-background">
      <div className="flex h-full overflow-hidden">
        <Suspense>
          <AppSidebar permissions={org.permissions} defaultCollapsed={collapsed} />
        </Suspense>
        <div className="flex min-w-0 flex-1 flex-col">
          <LiveModeBar decision={decision} />
          {/* The top bar and the item's tabs read as one header: the bar drops its rule when tabs follow. */}
          <div className="shrink-0 bg-card has-[[data-page-tabs]]:[&>header]:border-b-0">
          <header className="flex h-14 shrink-0 items-center gap-3 border-b bg-card px-4 md:px-6">
            <MobileNavigation permissions={org.permissions} />
            <div className="min-w-0 flex-1">
              <Suspense>
                <Breadcrumbs permissions={org.permissions} />
              </Suspense>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <ExecutionModeIndicator decision={decision} />
              <ThemeToggle />
              <UserMenu
                name={session.fullName || session.email}
                email={session.email}
                roleName={org.role_name}
                aal={session.aal}
              />
            </div>
          </header>
          <Suspense>
            <PageTabs permissions={org.permissions} />
          </Suspense>
          </div>
          {/* A page marked data-page-fill fits the window on large screens (page-fit) and scrolls inside itself (e.g. its table). */}
          {/* `relative`: absolutely positioned content (screen-reader text, hidden form controls) is
              placed and clipped inside the page's own scroll area, not against the document, where it
              made the whole window scroll and showed a blank band under the app. */}
          <main id="main" className="scrollbar-thin relative min-w-0 flex-1 overflow-y-auto page-fit:has-[[data-page-fill]]:overflow-hidden">
            <div className="mx-auto w-full max-w-[1600px] space-y-5 px-4 py-5 md:px-6 page-fit:has-[[data-page-fill]]:h-full page-fit:has-[[data-page-fill]]:py-4">
              {children}
            </div>
          </main>
        </div>
      </div>
      <CommandPalette permissions={org.permissions} />
      <Suspense>
        <NavigationProgress />
      </Suspense>
    </div>
    </OrderSignalsProvider>
  );
}
