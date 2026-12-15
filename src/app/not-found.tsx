import Link from "next/link";
import { BrandMark } from "@/components/app-shell/brand-mark";
import { Button } from "@/components/ui/button";

export default function NotFound() {
  return (
    <main className="flex min-h-svh flex-col items-center justify-center gap-6 p-4 text-center">
      <BrandMark />
      <div className="space-y-2">
        <p className="font-mono text-[11px] tracking-wider text-foreground-lighter uppercase">404</p>
        <h1 className="text-2xl font-normal tracking-tight text-heading">Page not found</h1>
        <p className="text-sm text-foreground-light">It may belong to a feature planned for a later phase.</p>
      </div>
      <Button asChild variant="outline">
        <Link href="/automation">Go to the Control Centre</Link>
      </Button>
    </main>
  );
}
