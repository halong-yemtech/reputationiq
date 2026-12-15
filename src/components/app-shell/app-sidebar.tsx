"use client";

import { ChevronRightIcon, SearchIcon } from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { useState, useSyncExternalStore } from "react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Kbd } from "@/components/ui/kbd";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { BrandMark } from "./brand-mark";
import { openCommandPalette } from "./command-palette";
import {
  activeItem,
  NAV_AREAS,
  sectionHref,
  splitSection,
  visibleNavigation,
  type NavGroup,
  type NavItem,
} from "./navigation";

export const SIDEBAR_COOKIE = "riq_sidebar";

const OPEN_KEY = "riq.nav.sections";
const OPEN_EVENT = "riq:nav-open";

function subscribeOpenSections(onChange: () => void) {
  window.addEventListener("storage", onChange);
  window.addEventListener(OPEN_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onChange);
    window.removeEventListener(OPEN_EVENT, onChange);
  };
}

function readOpenSectionsRaw(): string | null {
  try {
    return window.localStorage.getItem(OPEN_KEY);
  } catch {
    return null;
  }
}

function parseOpenSections(raw: string | null): string[] {
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

/**
 * Primary navigation. One row per section, grouped under short area headings
 * (Grow, Revenue, Insight) with Automation and Settings at the foot. The open
 * section lists only its essential pages; the section bar above the page has
 * the rest. Other sections can be peeked open with their chevron (remembered
 * in this browser). The handle on the sidebar's right edge collapses it to
 * an icon rail whose icons open a menu of the section's pages; the width is
 * kept in a cookie so the server renders it.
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
      className="group/sidebar dark surface-navy relative hidden shrink-0 flex-col border-r bg-sidebar text-foreground transition-[width] duration-200 ease-out md:flex md:w-60 md:data-[collapsed=true]:w-[60px]"
    >
      <div className="flex h-14 shrink-0 items-center gap-2 px-3.5 group-data-[collapsed=true]/sidebar:justify-center group-data-[collapsed=true]/sidebar:px-0">
        <Link
          href="/"
          aria-label="ReputationIQ home"
          className="rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          <BrandMark withName={!collapsed} />
        </Link>
      </div>
      <SidebarNavigation permissions={permissions} collapsed={collapsed} />
      <CollapseHandle collapsed={collapsed} onToggle={toggle} />
    </aside>
  );
}

/**
 * A small round brand-coloured button straddling the sidebar's right border,
 * just above the first sections. Its double arrow points the way the sidebar
 * will move and turns over with a spring when the sidebar changes width. On
 * hover the button pops up slightly and the two arrows stretch that way, the
 * leading one first, then settle with a bounce; on press it squeezes in. Its
 * hit area is larger than the circle, and motion is off for people who ask
 * for reduced motion.
 */
function CollapseHandle({ collapsed, onToggle }: { collapsed: boolean; onToggle: () => void }) {
  const label = collapsed ? "Expand sidebar" : "Collapse sidebar";
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={onToggle}
          aria-label={label}
          aria-expanded={!collapsed}
          className={cn(
            "group/handle absolute top-[6.625rem] -right-[9px] z-20 flex size-[18px] items-center justify-center rounded-full border border-brand bg-sidebar text-brand shadow-card",
            "outline-none [transition:background-color_150ms_ease-out,color_150ms_ease-out,scale_450ms_var(--ease-spring)] after:absolute after:-inset-1.5 after:content-[''] motion-reduce:transition-none",
            "hover:scale-110 hover:bg-brand hover:text-brand-button-foreground active:scale-90 focus-visible:ring-2 focus-visible:ring-ring/50",
          )}
        >
          <DoubleArrow
            className={cn(
              "size-3 transition-transform duration-500 ease-spring motion-reduce:transition-none",
              collapsed && "rotate-180",
            )}
          />
        </button>
      </TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  );
}

/**
 * Two left-pointing chevrons. On hover of the handle each moves further left
 * (in its own drawing, so the move follows the arrow when it is turned over):
 * the leading chevron goes further and first, the trailing one follows.
 */
function DoubleArrow({ className }: { className?: string }) {
  const chevron = "transition-transform duration-500 ease-spring motion-reduce:transition-none";
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={3}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      className={className}
    >
      <path d="m11 17-5-5 5-5" className={cn(chevron, "group-hover/handle:-translate-x-[3px]")} />
      <path d="m18 17-5-5 5-5" className={cn(chevron, "delay-75 group-hover/handle:-translate-x-[1.5px]")} />
    </svg>
  );
}

/** Sections and their essential pages; shared by the desktop sidebar and the mobile drawer. */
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

  // Sections the member peeked open (kept in this browser); the current
  // section is always open. The server renders only the current one open.
  const peeked = parseOpenSections(useSyncExternalStore(subscribeOpenSections, readOpenSectionsRaw, () => null));
  const isOpen = (key: string) => key === current?.group.key || peeked.includes(key);
  const togglePeek = (key: string) => {
    const next = peeked.includes(key) ? peeked.filter((k) => k !== key) : [...peeked, key];
    try {
      window.localStorage.setItem(OPEN_KEY, JSON.stringify(next));
    } catch {
      // Private browsing: nothing is remembered.
    }
    window.dispatchEvent(new Event(OPEN_EVENT));
  };

  const areas = NAV_AREAS.map((area) => ({ ...area, groups: groups.filter((g) => g.area === area.key) })).filter(
    (a) => a.groups.length > 0,
  );

  if (collapsed) {
    return (
      <nav aria-label="Sections" className="scrollbar-thin flex flex-1 flex-col overflow-y-auto pb-3">
        <div className="px-2 pb-2">
          <SearchButton collapsed onOpen={onNavigate} />
        </div>
        {areas.map((area) => (
          <ul
            key={area.key}
            className={cn(
              "flex flex-col items-center gap-1 px-2",
              area.key === "system" ? "mt-auto pt-3" : area.title ? "mt-2 border-t pt-2" : "",
            )}
          >
            {area.groups.map((group) => (
              <li key={group.key}>
                <CollapsedSection group={group} active={group.key === current?.group.key} currentItem={current?.item} />
              </li>
            ))}
          </ul>
        ))}
      </nav>
    );
  }

  return (
    <nav aria-label="Main" className="scrollbar-thin flex flex-1 flex-col overflow-y-auto px-2 pb-3">
      <div className="pb-2">
        <SearchButton collapsed={false} onOpen={onNavigate} />
      </div>
      {areas.map((area) => (
        <div key={area.key} className={cn(area.key === "system" ? "mt-auto pt-4" : area.title ? "pt-4" : "")}>
          {area.title ? (
            <p className="px-2 pb-1 text-[11px] font-medium tracking-wide text-foreground-muted uppercase">{area.title}</p>
          ) : null}
          <ul className="space-y-px">
            {area.groups.map((group) => (
              <SectionRow
                key={group.key}
                group={group}
                active={group.key === current?.group.key}
                open={isOpen(group.key)}
                currentItem={current?.item}
                onTogglePeek={() => togglePeek(group.key)}
                onNavigate={onNavigate}
              />
            ))}
          </ul>
        </div>
      ))}
    </nav>
  );
}

/** Search (command palette); in the sidebar so it is one click from anywhere. */
function SearchButton({ collapsed, onOpen }: { collapsed: boolean; onOpen?: () => void }) {
  // In the mobile drawer, close the drawer before the palette opens.
  const open = () => {
    onOpen?.();
    openCommandPalette();
  };
  if (collapsed) {
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            onClick={open}
            aria-label="Search"
            className="mx-auto flex size-9 items-center justify-center rounded-md text-foreground-lighter transition-colors outline-none hover:bg-sidebar-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50"
          >
            <SearchIcon className="size-[18px]" aria-hidden />
          </button>
        </TooltipTrigger>
        <TooltipContent side="right">Search</TooltipContent>
      </Tooltip>
    );
  }
  return (
    <button
      type="button"
      onClick={open}
      className="flex h-8 w-full items-center gap-2 rounded-md border bg-control px-2 text-[13px] text-foreground-lighter shadow-card transition-colors outline-none hover:border-border-strong hover:text-foreground-light focus-visible:ring-2 focus-visible:ring-ring/50"
    >
      <SearchIcon className="size-3.5 shrink-0" aria-hidden />
      <span className="flex-1 text-left">Search</span>
      <Kbd>⌘K</Kbd>
    </button>
  );
}

function SectionRow({
  group,
  active,
  open,
  currentItem,
  onTogglePeek,
  onNavigate,
}: {
  group: NavGroup;
  active: boolean;
  open: boolean;
  currentItem?: NavItem;
  onTogglePeek: () => void;
  onNavigate?: () => void;
}) {
  const Icon = group.icon;
  const href = sectionHref(group);
  const pages = group.items.filter((i) => i.href);
  const { primary } = splitSection(group, active ? currentItem : undefined);
  // A section of one page is a plain link; its page is the section.
  const nested = pages.length > 1;
  const showChildren = nested && open;
  const childrenId = `nav-${group.key}`;

  return (
    <li>
      <div className="group/row relative flex items-center">
        {href ? (
          <Link
            href={href}
            onClick={onNavigate}
            aria-current={active && !nested ? "page" : undefined}
            className={cn(
              "flex h-8 min-w-0 flex-1 items-center gap-2.5 rounded-md px-2 text-[13px] transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
              active ? "font-medium text-foreground" : "text-foreground-light hover:bg-sidebar-accent hover:text-foreground",
              active && !nested && "bg-sidebar-accent",
            )}
          >
            <Icon
              aria-hidden
              className={cn("size-4 shrink-0", active ? "text-brand" : "text-foreground-lighter group-hover/row:text-foreground-light")}
            />
            <span className="truncate">{group.title}</span>
          </Link>
        ) : (
          <span className="flex h-8 flex-1 items-center gap-2.5 px-2 text-[13px] text-foreground-muted">
            <Icon aria-hidden className="size-4 shrink-0" />
            <span className="truncate">{group.title}</span>
          </span>
        )}
        {nested && !active ? (
          <button
            type="button"
            onClick={onTogglePeek}
            aria-expanded={open}
            aria-controls={childrenId}
            aria-label={`${open ? "Hide" : "Show"} ${group.title} pages`}
            className={cn(
              "absolute right-1 flex size-6 items-center justify-center rounded text-foreground-lighter transition-[opacity,color] outline-none hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring/50",
              open ? "opacity-100" : "opacity-0 group-hover/row:opacity-100",
            )}
          >
            <ChevronRightIcon aria-hidden className={cn("size-3.5 transition-transform duration-150", open && "rotate-90")} />
          </button>
        ) : null}
      </div>
      {showChildren ? (
        <ul id={childrenId} className="relative mt-px mb-1 ml-[17px] space-y-px border-l pl-2">
          {primary.map((item) => (
            <PageLink key={item.title} item={item} active={active && item === currentItem} onNavigate={onNavigate} />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

function PageLink({ item, active, onNavigate }: { item: NavItem; active: boolean; onNavigate?: () => void }) {
  if (!item.href) {
    return (
      <li title={`Planned for phase ${item.phase}`} className="flex h-7 items-center gap-2 rounded-md px-2 text-[13px] text-foreground-muted">
        <span className="flex-1 truncate">{item.title}</span>
        <span className="text-[10px]">
          <span className="sr-only">planned for phase </span>P{item.phase}
        </span>
      </li>
    );
  }
  return (
    <li className="relative">
      {/* The guide line turns brand beside the current page. */}
      {active ? <span aria-hidden className="absolute inset-y-1 -left-[9px] w-0.5 rounded-full bg-brand" /> : null}
      <Link
        href={item.href}
        onClick={onNavigate}
        aria-current={active ? "page" : undefined}
        className={cn(
          "flex h-7 items-center rounded-md px-2 text-[13px] transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
          active ? "bg-sidebar-accent font-medium text-foreground" : "text-foreground-lighter hover:bg-sidebar-accent hover:text-foreground",
        )}
      >
        <span className="truncate">{item.title}</span>
      </Link>
    </li>
  );
}

function CollapsedSection({ group, active, currentItem }: { group: NavGroup; active: boolean; currentItem?: NavItem }) {
  const Icon = group.icon;
  const { primary, more } = splitSection(group, active ? currentItem : undefined);
  const item = (i: NavItem) => {
    const ItemIcon = i.icon;
    const current = active && i === currentItem;
    return i.href ? (
      <DropdownMenuItem key={i.title} asChild>
        <Link href={i.href} aria-current={current ? "page" : undefined} className={cn(current && "font-medium text-foreground")}>
          <ItemIcon aria-hidden className={cn(current ? "text-brand" : "text-foreground-lighter")} />
          {i.title}
        </Link>
      </DropdownMenuItem>
    ) : (
      <DropdownMenuItem key={i.title} disabled>
        <ItemIcon aria-hidden />
        {i.title}
      </DropdownMenuItem>
    );
  };
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger
            aria-label={group.title}
            className={cn(
              "relative flex size-9 items-center justify-center rounded-md transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
              active ? "bg-sidebar-accent text-foreground" : "text-foreground-lighter hover:bg-sidebar-accent hover:text-foreground",
            )}
          >
            {active ? <span aria-hidden className="absolute inset-y-2 -left-2 w-0.75 rounded-r-full bg-brand" /> : null}
            <Icon aria-hidden className={cn("size-[18px]", active && "text-brand")} />
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="right">{group.title}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent side="right" align="start" className="w-56">
        <DropdownMenuLabel className="text-xs text-foreground-lighter">{group.title}</DropdownMenuLabel>
        <DropdownMenuGroup>{primary.map(item)}</DropdownMenuGroup>
        {more.length > 0 ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-[11px] font-normal text-foreground-muted">More</DropdownMenuLabel>
            <DropdownMenuGroup>{more.map(item)}</DropdownMenuGroup>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
