import { Alert } from "@/ui/alert";
import { CAPABILITY_LABELS, type Capability } from "./form-state";

/** Honest notice for workspace operations the reservation module does not offer yet. */
export function CapabilityNotice({ missing }: { missing: Capability[] }) {
  if (missing.length === 0) return null;
  return (
    <div data-testid="capability-unavailable" data-missing={missing.join(",")}>
      <Alert tone="info" title="Operaciones aún no disponibles">
        <p>
          El módulo de reservas de esta instalación todavía no ofrece:{" "}
          {missing.map((name) => CAPABILITY_LABELS[name]).join(", ")}. Los controles se muestran
          para revisar los datos, pero no guardan cambios hasta que la operación esté disponible.
        </p>
      </Alert>
    </div>
  );
}
