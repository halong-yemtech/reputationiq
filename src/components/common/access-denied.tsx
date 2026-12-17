import { LockKeyholeIcon } from "lucide-react";
import { permissionLabel } from "@/lib/auth/permissions";
import { EmptyState } from "./empty-state";

export function AccessDenied({ permission }: { permission: string }) {
  return (
    <div className="rounded-xl border bg-card shadow-card">
      <EmptyState
        icon={LockKeyholeIcon}
        title="You do not have access to this page"
        description={
          <>
            It requires the <span className="font-medium text-foreground">{permissionLabel(permission)}</span> permission. Ask an administrator
            if you need it.
          </>
        }
      />
    </div>
  );
}
