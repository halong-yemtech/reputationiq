"use client";

import { CheckIcon, ChevronsUpDownIcon } from "lucide-react";
import { useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { switchOrganisation } from "@/server/actions/organisation";

export interface OrganisationOption {
  id: string;
  name: string;
}

/** Organisation name in the header; a menu to switch when the member belongs to several. */
export function OrganisationSwitcher({ organisations, activeId }: { organisations: OrganisationOption[]; activeId: string }) {
  const [pending, startTransition] = useTransition();
  const active = organisations.find((o) => o.id === activeId);
  const name = active?.name ?? "Organisation";

  if (organisations.length < 2) {
    return <span className="truncate text-sm font-medium text-foreground">{name}</span>;
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          disabled={pending}
          className="h-7 max-w-64 min-w-0 shrink gap-1.5 px-2 text-sm font-medium text-foreground"
          aria-label={`Organisation: ${name}. Switch organisation`}
        >
          <span className="truncate">{name}</span>
          <ChevronsUpDownIcon className="text-foreground-lighter" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        <DropdownMenuLabel className="font-mono text-[11px] tracking-wider text-foreground-lighter uppercase">
          Organisations
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        {organisations.map((o) => (
          <DropdownMenuItem
            key={o.id}
            onSelect={() => {
              if (o.id === activeId) return;
              startTransition(async () => {
                const result = await switchOrganisation(o.id);
                if (result && !result.ok) toast.error(result.error);
              });
            }}
          >
            <span className="truncate">{o.name}</span>
            {o.id === activeId ? <CheckIcon className="ml-auto" aria-label="Current organisation" /> : null}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
