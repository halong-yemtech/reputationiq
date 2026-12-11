import { ShieldAlertIcon } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";

export function AccessDenied({ permission }: { permission: string }) {
  return (
    <Alert>
      <ShieldAlertIcon />
      <AlertTitle>You do not have access to this page</AlertTitle>
      <AlertDescription>
        It requires the <code className="font-mono">{permission}</code> permission. Ask an administrator if you need it.
      </AlertDescription>
    </Alert>
  );
}
