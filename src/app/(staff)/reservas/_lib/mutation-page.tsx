import Link from "next/link";
import type { ReactNode } from "react";
import type { ReservationDetail, ReservationStatus } from "@/contracts/reservations";
import { STATUS_LABELS } from "@/contracts/reservations";
import { authorize } from "@/modules/access";
import { Alert } from "@/ui/alert";
import { buttonClass } from "@/ui/button";
import { requireStaff } from "../../staff-context";

const EDITABLE: ReservationStatus[] = ["pending", "confirmed", "in_house"];

/**
 * Loads a reservation for a mutation form, or returns the Spanish reason it cannot be
 * edited (not found, permission, status).
 */
export async function loadForMutation(id: string): Promise<
  | {
      ok: true;
      reservation: ReservationDetail;
      context: Awaited<ReturnType<typeof requireStaff>>;
    }
  | { ok: false; view: ReactNode }
> {
  const context = await requireStaff();
  const back = (
    <Link href={`/reservas/${id}`} className={buttonClass("secondary")}>
      Volver a la reserva
    </Link>
  );
  if (!authorize(context.actor, "reservations.manage")) {
    return {
      ok: false,
      view: (
        <div className="max-w-3xl space-y-4">
          <Alert tone="error">No tiene permiso para modificar reservas en este hotel.</Alert>
          {back}
        </div>
      ),
    };
  }
  const result = await context.reservations.getReservation(id);
  if (result.status !== "ok") {
    return {
      ok: false,
      view: (
        <div className="max-w-3xl space-y-4">
          <Alert tone="error" title="Reserva no disponible">
            {result.message}
          </Alert>
          <Link href="/calendario" className={buttonClass("secondary")}>
            Volver al calendario
          </Link>
        </div>
      ),
    };
  }
  if (!EDITABLE.includes(result.data.status)) {
    return {
      ok: false,
      view: (
        <div className="max-w-3xl space-y-4">
          <Alert tone="info" title="Reserva no editable">
            La reserva {result.data.code} está {STATUS_LABELS[result.data.status].toLowerCase()}; no
            se puede modificar.
          </Alert>
          {back}
        </div>
      ),
    };
  }
  return { ok: true, reservation: result.data, context };
}
