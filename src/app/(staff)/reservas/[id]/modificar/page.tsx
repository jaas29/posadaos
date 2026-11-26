import type { Route } from "next";
import { PageHeader } from "@/ui/workspace";
import styles from "../../_components/records.module.css";
import type { Metadata } from "next";
import { SOURCE_LABELS } from "@/contracts/reservations";
import { Alert } from "@/ui/alert";
import { CapabilityNotice } from "../../_lib/capability-notice";
import { loadRoomTypes } from "../../_lib/load";
import { loadForMutation } from "../../_lib/mutation-page";
import { ChangeForm } from "./change-form";
import { getRateContext } from "../../../tarifas/_lib/context";

export const metadata: Metadata = { title: "Modificar reserva" };

export default async function ChangeReservationPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const loaded = await loadForMutation(id);
  if (!loaded.ok) return loaded.view;
  const { reservation: r, context } = loaded;
  const roomTypes = await loadRoomTypes(context.actor);
  if (!roomTypes) {
    return (
      <Alert tone="error">No se pudieron cargar los tipos de habitación. Intente de nuevo.</Alert>
    );
  }
  const available = typeof context.reservations.changeReservation === "function";
  const rateContext = await getRateContext();
  const listedPlans =
    rateContext.service.mode === "database" ? await rateContext.service.listPlans() : null;
  const ratePlans =
    listedPlans?.status === "ok"
      ? listedPlans.data.map(({ id, name, currency }) => ({ id, name, currency }))
      : [];

  return (
    <div className={`${styles.workspace} space-y-6`}>
      <PageHeader
        title={`Modificar reserva ${r.code}`}
        eyebrow="RECEPCIÓN"
        description={
          <>
            {r.guest.fullName} · origen {SOURCE_LABELS[r.source]} (se conserva) · revisión{" "}
            {r.revision} · {context.actor.property.name}
          </>
        }
        back={{ href: `/reservas/${r.id}` as Route, label: "Reserva" }}
      />
      {available ? null : <CapabilityNotice missing={["changeReservation"]} />}
      <ChangeForm
        reservation={r}
        roomTypes={roomTypes}
        idempotencyKey={crypto.randomUUID()}
        available={available}
        ratePlans={ratePlans}
      />
    </div>
  );
}
