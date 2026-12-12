import { ShieldAlertIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { permissionLabel } from "@/lib/auth/permissions";

export function AccessDenied({ permission }: { permission: string }) {
  return (
    <Alert>
      <ShieldAlertIcon />
      <AlertTitle>You do not have access to this page</AlertTitle>
      <AlertDescription>
        It requires the <span className="font-medium text-foreground">{permissionLabel(permission)}</span> permission. Ask an
        administrator if you need it.
      </AlertDescription>
    </Alert>
  );
}
