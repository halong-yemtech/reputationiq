"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState } from "react";
import { cn } from "@/lib/utils";
import {
  isActiveHref,
  sectionForPath,
  sectionHref,
  sectionPhase,
  visibleNavigation,
  type NavGroup,
  type NavItem,
} from "./navigation";

/**
 * Desktop navigation: an icon rail of sections (expands on hover or keyboard
 * focus) next to a menu listing the selected section's pages. A section with
 * no page yet can be opened in the menu to see what is planned for it; it is
 * never linked to a placeholder page.
 */
export function AppNavigation({ permissions }: { permissions: string[] }) {
  const pathname = usePathname();
  const groups = visibleNavigation(permissions);
  const current = sectionForPath(groups, pathname);
  // A previewed section is tied to the path it was opened on, so navigating
  // anywhere returns the menu to the current page's section.
  const [preview, setPreview] = useState<{ key: string; path: string } | null>(null);
  const previewKey = preview?.path === pathname ? preview.key : null;
  const selected = groups.find((g) => g.key === previewKey) ?? current ?? groups[0];

  return (
    <>
      <SectionRail
        groups={groups}
        selectedKey={selected?.key}
        onPreview={(key) => setPreview({ key, path: pathname })}
      />
      {selected ? <SectionMenu group={selected} pathname={pathname} /> : null}
    </>
  );
}

const ADMIN_KEY = "admin";

function SectionRail({
  groups,
  selectedKey,
  onPreview,
}: {
  groups: NavGroup[];
  selectedKey: string | undefined;
  onPreview: (key: string) => void;
}) {
  const top = groups.filter((g) => g.key !== ADMIN_KEY);
  const bottom = groups.filter((g) => g.key === ADMIN_KEY);
  return (
    <div className="relative hidden w-14 shrink-0 md:block">
      <nav
        aria-label="Sections"
        className="group/rail absolute inset-y-0 left-0 z-30 flex w-14 flex-col justify-between overflow-x-hidden overflow-y-auto border-r bg-sidebar py-2 transition-[width,box-shadow] duration-200 ease-out has-focus-visible:w-60 has-focus-visible:shadow-2xl hover:w-60 hover:shadow-2xl hover:delay-150"
      >
        <ul className="space-y-0.5">
          {top.map((g) => (
            <RailItem key={g.key} group={g} selected={g.key === selectedKey} onPreview={onPreview} />
          ))}
        </ul>
        <ul className="space-y-0.5 border-t pt-2">
          {bottom.map((g) => (
            <RailItem key={g.key} group={g} selected={g.key === selectedKey} onPreview={onPreview} />
          ))}
        </ul>
      </nav>
    </div>
  );
}

function RailItem({
  group,
  selected,
  onPreview,
}: {
  group: NavGroup;
  selected: boolean;
  onPreview: (key: string) => void;
}) {
  const Icon = group.icon;
  const href = sectionHref(group);
  const className = cn(
    "mx-2 flex h-9 w-[calc(100%-1rem)] items-center gap-3 rounded-md px-2.5 text-sm whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
    selected
      ? "bg-surface-300 text-foreground"
      : "text-foreground-lighter hover:bg-surface-200 hover:text-foreground",
  );
  const label = (
    <span className="truncate opacity-0 transition-opacity duration-150 group-has-focus-visible/rail:opacity-100 group-hover/rail:opacity-100">
      {group.title}
    </span>
  );

  if (href) {
    return (
      <li>
        <Link href={href} className={className} aria-current={selected ? "true" : undefined}>
          <Icon className="size-[18px] shrink-0" aria-hidden />
          {label}
        </Link>
      </li>
    );
  }
  const phase = sectionPhase(group);
  return (
    <li>
      <button type="button" className={className} aria-pressed={selected} onClick={() => onPreview(group.key)}>
        <Icon className="size-[18px] shrink-0" aria-hidden />
        {label}
        <span className="ml-auto font-mono text-[10px] text-foreground-muted opacity-0 transition-opacity group-has-focus-visible/rail:opacity-100 group-hover/rail:opacity-100">
          <span className="sr-only">planned for phase </span>P{phase}
        </span>
      </button>
    </li>
  );
}

function SectionMenu({ group, pathname }: { group: NavGroup; pathname: string }) {
  const available = group.items.filter((i) => i.href);
  const planned = group.items.filter((i) => !i.href);
  return (
    <nav
      aria-label={`${group.title} pages`}
      className="hidden w-60 shrink-0 flex-col overflow-y-auto border-r bg-sidebar lg:flex"
    >
      <div className="flex h-12 shrink-0 items-center border-b px-5">
        <h2 className="truncate text-[15px] font-medium">{group.title}</h2>
      </div>
      <div className="space-y-6 px-3 py-4">
        {available.length > 0 ? (
          <MenuGroup title="Pages">
            {available.map((item) => (
              <PageLink key={item.title} item={item} active={isActiveHref(pathname, item.href!)} />
            ))}
          </MenuGroup>
        ) : (
          <p className="px-2 text-xs leading-relaxed text-foreground-lighter">
            Nothing here yet. This section arrives in phase {sectionPhase(group)}.
          </p>
        )}
        {planned.length > 0 ? (
          <MenuGroup title="Planned">
            {planned.map((item) => (
              <PlannedItem key={item.title} item={item} />
            ))}
          </MenuGroup>
        ) : null}
      </div>
    </nav>
  );
}

export function MenuGroup({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <p className="px-2 pb-1.5 font-mono text-[11px] tracking-wider text-foreground-lighter uppercase">{title}</p>
      <ul className="space-y-px">{children}</ul>
    </div>
  );
}

export function PageLink({ item, active, onNavigate }: { item: NavItem; active: boolean; onNavigate?: () => void }) {
  return (
    <li>
      <Link
        href={item.href!}
        onClick={onNavigate}
        aria-current={active ? "page" : undefined}
        className={cn(
          "flex h-8 items-center rounded-md px-2 text-sm transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring/50",
          active
            ? "bg-surface-300 text-foreground"
            : "text-foreground-light hover:bg-surface-200 hover:text-foreground",
        )}
      >
        <span className="truncate">{item.title}</span>
      </Link>
    </li>
  );
}

export function PlannedItem({ item }: { item: NavItem }) {
  return (
    <li
      title={`Planned for phase ${item.phase}`}
      className="flex h-8 items-center justify-between gap-2 rounded-md px-2 text-sm text-foreground-lighter/70"
    >
      <span className="truncate">{item.title}</span>
      <span className="shrink-0 rounded border border-border px-1 font-mono text-[10px] leading-4 text-foreground-lighter">
        <span className="sr-only">planned for phase </span>P{item.phase}
      </span>
    </li>
  );
}
