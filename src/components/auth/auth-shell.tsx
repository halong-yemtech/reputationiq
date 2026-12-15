import { FlaskConicalIcon, ScrollTextIcon, ShieldCheckIcon } from "lucide-react";
import type { ReactNode } from "react";
import { BrandMark } from "@/components/app-shell/brand-mark";

const FACTS = [
  {
    icon: FlaskConicalIcon,
    title: "Simulation by default",
    body: "Nothing reaches real businesses, providers or banks until live mode is explicitly approved.",
  },
  {
    icon: ShieldCheckIcon,
    title: "Fail-closed automation",
    body: "Kill switches and permissions are enforced in the database. Anything unknown counts as stop.",
  },
  {
    icon: ScrollTextIcon,
    title: "Audited staff actions",
    body: "Staff actions go to an append-only audit log, with reasons for sensitive changes.",
  },
];

/** Two-column layout for signed-out and set-up pages: form left, product notes right. */
export function AuthShell({ title, description, children }: { title: string; description: ReactNode; children: ReactNode }) {
  return (
    <div className="flex min-h-svh">
      <main className="flex flex-1 flex-col">
        <div className="px-6 py-5 sm:px-10">
          <BrandMark withName />
        </div>
        <div className="flex flex-1 items-center justify-center px-6 pb-16 sm:px-10">
          <div className="w-full max-w-sm space-y-8">
            <div className="space-y-2">
              <h1 className="text-3xl font-normal tracking-tight text-heading">{title}</h1>
              <p className="text-sm text-foreground-light">{description}</p>
            </div>
            {children}
          </div>
        </div>
      </main>
      <aside className="dark surface-navy hidden flex-1 items-center justify-center border-l bg-background px-12 text-foreground lg:flex">
        <div className="max-w-md space-y-8">
          <p className="font-mono text-[11px] tracking-wider text-foreground-lighter uppercase">Operations CRM</p>
          <p className="text-2xl leading-snug font-normal tracking-tight text-foreground">
            Legitimate, policy-based review disputes, run with guardrails.
          </p>
          <ul className="space-y-5">
            {FACTS.map(({ icon: Icon, title, body }) => (
              <li key={title} className="flex gap-3">
                <span className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md border bg-surface-100 text-brand-link">
                  <Icon className="size-4" aria-hidden />
                </span>
                <span className="space-y-0.5">
                  <span className="block text-sm font-medium text-foreground">{title}</span>
                  <span className="block text-sm text-foreground-lighter">{body}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      </aside>
    </div>
  );
}
