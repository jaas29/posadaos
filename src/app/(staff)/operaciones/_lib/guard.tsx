import { authorize } from "@/modules/access";
import type { Actor } from "@/contracts/access";
import { Alert } from "@/ui/alert";

export function OperationsDenied({ actor }: { actor: Actor }) {
  if (authorize(actor, "operations.manage")) return null;
  return <Alert tone="error">Su rol no tiene acceso a operaciones en este hotel.</Alert>;
}
