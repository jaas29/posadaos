import type { Route } from "next";
import { PageHeader } from "@/ui/workspace";
import styles from "../../_components/records.module.css";
import type { Metadata } from "next";
import { formatLocalDate } from "@/contracts/dates";
import { SOURCE_LABELS, STATUS_LABELS } from "@/contracts/reservations";
import { CapabilityNotice } from "../../_lib/capability-notice";
import { loadForMutation } from "../../_lib/mutation-page";
import { CancelForm } from "./cancel-form";

export const metadata: Metadata = { title: "Cancelar reserva" };

export default async function CancelReservationPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const loaded = await loadForMutation(id);
  if (!loaded.ok) return loaded.view;
  const { reservation: r, context } = loaded;
  const available = typeof context.reservations.cancelReservation === "function";

  return (
    <div className={`${styles.workspace} space-y-6`}>
      <PageHeader
        title={`Cancelar reserva ${r.code}`}
        eyebrow="RECEPCIÓN"
        description={
          <>
            {r.guest.fullName} · {SOURCE_LABELS[r.source]} · {STATUS_LABELS[r.status]} · revisión{" "}
            {r.revision} · {context.actor.property.name}
          </>
        }
        back={{ href: `/reservas/${r.id}` as Route, label: "Reserva" }}
      />
      {available ? null : <CapabilityNotice missing={["cancelReservation"]} />}
      <section className={`${styles.section} text-sm`}>
        <h2 className="font-semibold">Se cancelarán estas habitaciones</h2>
        <ul className="mt-2 list-disc pl-5">
          {r.items.map((item) => (
            <li key={item.id}>
              {item.roomTypeName}: {formatLocalDate(item.arrival)} →{" "}
              {formatLocalDate(item.departure)} ({item.nights} noche{item.nights === 1 ? "" : "s"})
            </li>
          ))}
        </ul>
        <p className="mt-3 text-stone-600">
          La cancelación libera el inventario y conserva la reserva, su origen y su historial. No
          emite ningún reembolso: cualquier devolución se gestiona por separado.
        </p>
      </section>
      <CancelForm
        reservationId={r.id}
        code={r.code}
        revision={r.revision}
        idempotencyKey={crypto.randomUUID()}
        available={available}
      />
    </div>
  );
}
