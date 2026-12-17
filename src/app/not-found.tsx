import Link from "next/link";
import { BrandMark } from "@/components/app-shell/brand-mark";
import { Button } from "@/components/ui/button";

export default function NotFound() {
  return (
    <main className="flex min-h-svh flex-col items-center justify-center gap-6 p-4 text-center">
      <BrandMark />
      <div className="space-y-2">
        <p className="font-mono text-[11px] tracking-wider text-foreground-lighter uppercase">404</p>
        <h1 className="text-2xl font-semibold tracking-tight text-heading">Page not found</h1>
        <p className="text-sm text-foreground-light">The address may be mistyped, or the page was removed.</p>
      </div>
      <Button asChild>
        <Link href="/">Go to Today</Link>
      </Button>
    </main>
  );
}
