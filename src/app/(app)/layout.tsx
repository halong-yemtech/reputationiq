import Link from "next/link";
import { AppNavigation } from "@/components/app-shell/app-navigation";
import { BrandMark } from "@/components/app-shell/brand-mark";
import { ExecutionModeIndicator, LiveModeBar } from "@/components/app-shell/execution-mode";
import { MobileNavigation } from "@/components/app-shell/mobile-navigation";
import { OrganisationSwitcher } from "@/components/app-shell/organisation-switcher";
import { UserMenu } from "@/components/app-shell/user-menu";
import { liveSideEffectsFlag } from "@/lib/env/server";
import { resolveExecutionMode } from "@/lib/safety/live-mode";
import { requireOrganisation } from "@/server/auth/session";

/**
 * App shell: a full-width top bar (product mark, organisation, execution mode,
 * account), then the section rail, the section menu and the page.
 */
export default async function AppLayout({ children }: LayoutProps<"/">) {
  const session = await requireOrganisation();
  const org = session.active;
  const decision = resolveExecutionMode(org.execution_mode, liveSideEffectsFlag());

  return (
    <div className="flex h-svh flex-col overflow-hidden">
      <LiveModeBar decision={decision} />
      <header className="flex h-12 shrink-0 items-center gap-2 border-b bg-sidebar px-3">
        <MobileNavigation permissions={org.permissions} />
        <Link
          href="/automation"
          aria-label="ReputationIQ home"
          className="hidden shrink-0 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring/50 sm:block"
        >
          <BrandMark />
        </Link>
        <span aria-hidden className="hidden text-lg font-light text-foreground-muted select-none sm:inline">
          /
        </span>
        <div className="flex min-w-0 items-center">
          <OrganisationSwitcher
            organisations={session.memberships.map((m) => ({ id: m.organisation_id, name: m.organisation_name }))}
            activeId={org.organisation_id}
          />
        </div>
        <div className="shrink-0">
          <ExecutionModeIndicator decision={decision} />
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-3">
          <span className="hidden text-xs text-foreground-lighter sm:inline">{org.role_name}</span>
          <UserMenu
            name={session.fullName || session.email}
            email={session.email}
            roleName={org.role_name}
            aal={session.aal}
          />
        </div>
      </header>
      <div className="flex min-h-0 flex-1">
        <AppNavigation permissions={org.permissions} />
        <main id="main" className="min-w-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-[1400px] space-y-6 px-4 py-6 md:px-8 md:py-8">{children}</div>
        </main>
      </div>
    </div>
  );
}
