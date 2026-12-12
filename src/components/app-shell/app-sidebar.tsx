"use client";

import { ChevronDownIcon, ChevronsLeftIcon, ChevronsRightIcon } from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { BrandMark } from "./brand-mark";
import { activeItem, visibleNavigation, type NavGroup, type NavItem } from "./navigation";

export const SIDEBAR_COOKIE = "riq_sidebar";

const OPEN_KEY = "riq.nav.open";
const OPEN_EVENT = "riq:nav-open";

function subscribeOpenGroups(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(OPEN_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(OPEN_EVENT, onChange);
  };
}

function readOpenGroupsRaw(): string | null {
  try {
    return window.localStorage.getItem(OPEN_KEY);
  } catch {
    return null;
  }
}

function parseOpenGroups(raw: string | null): string[] | null {
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : null;
  } catch {
    return null;
  }
}

/**
 * Primary navigation: one sidebar with every section as a collapsible group,
 * each page with its own icon. Collapses to an icon rail (each section opens a
 * menu of its pages); the choice is remembered in a cookie so the server
 * renders the same width.
 */
export function AppSidebar({
  permissions,
  defaultCollapsed,
}: {
  permissions: string[];
  defaultCollapsed: boolean;
}) {
  const [collapsed, setCollapsed] = useState(defaultCollapsed);
  const toggle = () => {
    const next = !collapsed;
    setCollapsed(next);
    document.cookie = `${SIDEBAR_COOKIE}=${next ? "collapsed" : "expanded"}; path=/; max-age=31536000; samesite=lax`;
  };

  return (
    <aside
      data-collapsed={collapsed}
      className="group/sidebar hidden shrink-0 flex-col border-r bg-sidebar transition-[width] duration-200 ease-out md:flex md:w-64 md:data-[collapsed=true]:w-[60px]"
    >
      <div className="flex h-14 shrink-0 items-center gap-2 border-b px-3 group-data-[collapsed=true]/sidebar:justify-center group-data-[collapsed=true]/sidebar:px-0">
        <Link
          href="/"
          aria-label="ReputationIQ home"
          className="rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          <BrandMark withName={!collapsed} />
        </Link>
      </div>
      <SidebarNavigation permissions={permissions} collapsed={collapsed} />
      <div className="shrink-0 border-t p-2">
        <Button
          variant="ghost"
          size="sm"
          onClick={toggle}
          className="w-full justify-start gap-2 text-foreground-lighter group-data-[collapsed=true]/sidebar:justify-center"
          aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
        >
          {collapsed ? <ChevronsRightIcon /> : <ChevronsLeftIcon />}
          {!collapsed ? <span>Collapse</span> : null}
        </Button>
      </div>
    </aside>
  );
}

/** Section groups and their pages; shared by the desktop sidebar and the mobile drawer. */
export function SidebarNavigation({
  permissions,
  collapsed = false,
  onNavigate,
}: {
  permissions: string[];
  collapsed?: boolean;
  onNavigate?: () => void;
}) {
  const pathname = usePathname();
  const search = useSearchParams();
  const groups = visibleNavigation(permissions);
  const current = activeItem(groups, pathname, search.toString());

  // Groups the member opened or closed (kept in this browser); the current
  // page's group always shows. The server renders the defaults.
  const openGroups = parseOpenGroups(useSyncExternalStore(subscribeOpenGroups, readOpenGroupsRaw, () => null));
  const isOpen = (key: string) => key === current?.group.key || (openGroups ?? ["overview"]).includes(key);
  const toggleGroup = (key: string) => {
    const base = openGroups ?? ["overview"];
    const next = isOpen(key) ? base.filter((k) => k !== key) : [...base, key];
    try {
      window.localStorage.setItem(OPEN_KEY, JSON.stringify(next));
    } catch {
      // Private browsing: nothing is remembered.
    }
    window.dispatchEvent(new Event(OPEN_EVENT));
  };

  if (collapsed) {
    return (
      <nav aria-label="Sections" className="scrollbar-thin flex-1 overflow-y-auto py-3">
        <ul className="flex flex-col items-center gap-1">
          {groups.map((group) => (
            <li key={group.key}>
              <CollapsedGroup group={group} active={group.key === current?.group.key} currentItem={current?.item} />
            </li>
          ))}
        </ul>
      </nav>
    );
  }

  return (
    <nav aria-label="Main" className="scrollbar-thin flex-1 space-y-1 overflow-y-auto px-2 py-3">
      {groups.map((group) => {
        const open = isOpen(group.key);
        const pinned = group.key === current?.group.key;
        return (
          <div key={group.key} className="pb-1">
            <button
              type="button"
              onClick={() => toggleGroup(group.key)}
              disabled={pinned}
              aria-expanded={open}
              className="flex h-7 w-full items-center gap-2 rounded-md px-2 text-left text-xs font-medium text-foreground-lighter transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 disabled:cursor-default disabled:hover:text-foreground-lighter"
            >
              <span className="flex-1 truncate">{group.title}</span>
              {!pinned ? (
                <ChevronDownIcon
                  className={cn("size-3.5 shrink-0 transition-transform duration-150", !open && "-rotate-90")}
                  aria-hidden
                />
              ) : null}
            </button>
            {open ? (
              <ul className="mt-0.5 space-y-px">
                {group.items.map((item) => (
                  <NavLink key={item.title} item={item} active={item === current?.item} onNavigate={onNavigate} />
                ))}
              </ul>
            ) : null}
          </div>
        );
      })}
    </nav>
  );
}

function ItemIcon({ item, active, className }: { item: Pick<NavItem, "icon">; active: boolean; className?: string }) {
  const Icon = item.icon;
  return (
    <Icon
      aria-hidden
      className={cn(
        "size-4 shrink-0",
        active ? "text-brand" : "text-foreground-lighter group-hover/link:text-foreground-light",
        className,
      )}
    />
  );
}

function NavLink({ item, active, onNavigate }: { item: NavItem; active: boolean; onNavigate?: () => void }) {
  if (!item.href) {
    return (
      <li
        title={`Planned for phase ${item.phase}`}
        className="flex h-8 items-center gap-2.5 rounded-md px-2 text-[13px] text-foreground-muted"
      >
        <ItemIcon item={item} active={false} />
        <span className="flex-1 truncate">{item.title}</span>
        <span className="text-[10px]">
          <span className="sr-only">planned for phase </span>P{item.phase}
        </span>
      </li>
    );
  }
  return (
    <li>
      <Link
        href={item.href}
        onClick={onNavigate}
        aria-current={active ? "page" : undefined}
        className={cn(
          "group/link relative flex h-8 items-center gap-2.5 rounded-md px-2 text-[13px] transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
          active
            ? "bg-sidebar-accent font-medium text-foreground before:absolute before:inset-y-1.5 before:-left-2 before:w-0.75 before:rounded-r-full before:bg-brand"
            : "text-foreground-light hover:bg-sidebar-accent hover:text-foreground",
        )}
      >
        <ItemIcon item={item} active={active} />
        <span className="truncate">{item.title}</span>
      </Link>
    </li>
  );
}

function CollapsedGroup({ group, active, currentItem }: { group: NavGroup; active: boolean; currentItem?: NavItem }) {
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger
            aria-label={group.title}
            className={cn(
              "flex size-9 items-center justify-center rounded-md transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
              active ? "bg-sidebar-accent text-foreground" : "text-foreground-lighter hover:bg-sidebar-accent hover:text-foreground",
            )}
          >
            <ItemIcon item={group} active={active} className="size-[18px]" />
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="right">{group.title}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent side="right" align="start" className="w-60">
        <DropdownMenuLabel className="text-xs text-foreground-lighter">{group.title}</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {group.items.map((item) =>
          item.href ? (
            <DropdownMenuItem key={item.title} asChild>
              <Link href={item.href} aria-current={item === currentItem ? "page" : undefined}>
                <ItemIcon item={item} active={item === currentItem} />
                {item.title}
              </Link>
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem key={item.title} disabled>
              <ItemIcon item={item} active={false} />
              {item.title}
            </DropdownMenuItem>
          ),
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
