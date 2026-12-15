import { cookies } from "next/headers";
import { Suspense } from "react";
import { AppSidebar, SIDEBAR_COOKIE } from "@/components/app-shell/app-sidebar";
import { CommandPalette } from "@/components/app-shell/command-palette";
import { ExecutionModeIndicator, LiveModeBar } from "@/components/app-shell/execution-mode";
import { MobileNavigation } from "@/components/app-shell/mobile-navigation";
import { NavigationProgress } from "@/components/app-shell/navigation-progress";
import { SectionBar } from "@/components/app-shell/section-bar";
import { Breadcrumbs, ThemeToggle } from "@/components/app-shell/top-bar";
import { UserMenu } from "@/components/app-shell/user-menu";
import { liveSideEffectsFlag } from "@/lib/env/server";
import { resolveExecutionMode } from "@/lib/safety/live-mode";
import { requireOrganisation } from "@/server/auth/session";

/**
 * App shell: the sidebar (search, sections and their essential pages), then a
 * top bar (breadcrumbs, execution mode, theme, account) and the section bar
 * (every page of the open section as a tab) above the page.
 * Layouts persist across navigations, so this renders once per visit. The
 * `@drawer` slot shows record pages over the current page when they are
 * reached by a link (intercepting routes; see src/lib/navigation/drawer-routes.ts).
 */
export default async function AppLayout({ children, drawer }: LayoutProps<"/">) {
  const session = await requireOrganisation();
  const org = session.active;
  const decision = resolveExecutionMode(org.execution_mode, liveSideEffectsFlag());
  const collapsed = (await cookies()).get(SIDEBAR_COOKIE)?.value === "collapsed";

  return (
    // The app sits in a rounded frame 8px in from every edge of the window.
    <div className="h-svh bg-background-alternative p-2">
      <div className="flex h-full overflow-hidden rounded-xl border bg-background shadow-card">
        <Suspense>
          <AppSidebar permissions={org.permissions} defaultCollapsed={collapsed} />
        </Suspense>
        <div className="flex min-w-0 flex-1 flex-col">
          <LiveModeBar decision={decision} />
          <header className="flex h-14 shrink-0 items-center gap-3 border-b bg-background/85 px-4 backdrop-blur md:px-6">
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
            <SectionBar permissions={org.permissions} />
          </Suspense>
          {/* A page marked data-page-fill fits the window on large screens (page-fit) and scrolls inside itself (e.g. its table). */}
          <main id="main" className="scrollbar-thin min-w-0 flex-1 overflow-y-auto page-fit:has-[[data-page-fill]]:overflow-hidden">
            <div className="mx-auto w-full max-w-[1600px] space-y-4 px-4 py-4 md:px-5 page-fit:has-[[data-page-fill]]:h-full page-fit:has-[[data-page-fill]]:py-3">
              {children}
            </div>
          </main>
        </div>
      </div>
      {/* Record pages reached by a link open here, over the current page (RouteDrawer). */}
      {drawer}
      <CommandPalette permissions={org.permissions} />
      <Suspense>
        <NavigationProgress />
      </Suspense>
    </div>
  );
}
