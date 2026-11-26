import type { Route } from "next";
import { PageHeader } from "@/ui/workspace";
import styles from "../../_components/records.module.css";
import type { Metadata } from "next";
import Link from "next/link";
import { formatLocalDate } from "@/contracts/dates";
import { Alert } from "@/ui/alert";
import { buttonClass } from "@/ui/button";
import { CapabilityNotice } from "../../_lib/capability-notice";
import { loadRoomTypes } from "../../_lib/load";
import { loadForMutation } from "../../_lib/mutation-page";
import { roomLookup, SegmentList } from "../../_lib/segment-list";
import { currentSegments, type RoomOccupancy } from "../../_lib/segments";
import { AssignForm } from "./assign-form";

export const metadata: Metadata = { title: "Asignar o mover habitación" };

const MAX_HINT_NIGHTS = 62;

export default async function AssignReservationPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ item?: string }>;
}) {
  const [{ id }, { item: itemId }] = await Promise.all([params, searchParams]);
  const loaded = await loadForMutation(id);
  if (!loaded.ok) return loaded.view;
  const { reservation: r, context } = loaded;
  const item = r.items.find((i) => i.id === itemId) ?? r.items[0];
  const roomTypes = await loadRoomTypes(context.actor);
  if (!item || !roomTypes) {
    return (
      <div className={`${styles.workspace} space-y-6`}>
        <Alert tone="error">No se pudieron cargar las habitaciones de la reserva.</Alert>
        <Link href={`/reservas/${r.id}`} className={buttonClass("secondary")}>
          Volver a la reserva
        </Link>
      </div>
    );
  }
  const type = roomTypes.find((t) => t.id === item.roomTypeId);
  const available = typeof context.reservations.assignReservation === "function";

  // Occupancy hints from the calendar for this stay; the server still decides conflicts.
  let occupancy: RoomOccupancy[] = [];
  let hintsAvailable = false;
  if (item.nights <= MAX_HINT_NIGHTS) {
    const calendar = await context.reservations.getCalendar({
      from: item.arrival,
      to: item.departure,
    });
    if (calendar.status === "ok") {
      hintsAvailable = true;
      const rooms = roomLookup(roomTypes);
      occupancy = calendar.data.entries
        .filter((e) => e.roomId !== null && e.stayItemId !== item.id)
        .map((e) => ({
          roomId: e.roomId!,
          code: `${e.code} (${rooms.get(e.roomId!)?.code ?? ""})`,
          arrival: e.arrival,
          departure: e.departure,
        }));
    }
  }

  return (
    <div className={`${styles.workspace} space-y-6`}>
      <PageHeader
        title={`Asignar o mover habitación · ${r.code}`}
        eyebrow="RECEPCIÓN"
        description={
          <>
            {r.guest.fullName} · {item.roomTypeName} · {formatLocalDate(item.arrival)} →{" "}
            {formatLocalDate(item.departure)} ({item.nights} noche{item.nights === 1 ? "" : "s"}) ·
            revisión {r.revision}
          </>
        }
        back={{ href: `/reservas/${r.id}` as Route, label: "Reserva" }}
      />
      {r.items.length > 1 ? (
        <nav aria-label="Habitaciones de la reserva" className="flex flex-wrap gap-2 text-sm">
          {r.items.map((other, index) => (
            <Link
              key={other.id}
              href={`/reservas/${r.id}/asignar?item=${other.id}`}
              aria-current={other.id === item.id ? "page" : undefined}
              className={buttonClass(other.id === item.id ? "primary" : "secondary")}
            >
              Habitación {index + 1} · {other.roomTypeName}
            </Link>
          ))}
        </nav>
      ) : null}
      {available ? null : <CapabilityNotice missing={["assignReservation"]} />}
      <section className={`${styles.section} text-sm`}>
        <h2 className="font-semibold">Asignación actual</h2>
        <div className="mt-2" data-testid="current-assignment">
          <SegmentList
            itemId={item.id}
            segments={currentSegments(item)}
            rooms={roomLookup(roomTypes, [item.assignedRoom])}
          />
        </div>
        <p className="mt-2 text-xs text-stone-500">
          Al guardar, la asignación anterior queda en el historial. Un cambio de habitación a mitad
          de la estadía requiere preparar la habitación de destino para esa fecha.
        </p>
      </section>
      <AssignForm
        key={item.id}
        reservationId={r.id}
        revision={r.revision}
        idempotencyKey={crypto.randomUUID()}
        stay={{ id: item.id, arrival: item.arrival, departure: item.departure }}
        initialSegments={currentSegments(item)}
        rooms={type?.rooms ?? []}
        occupancy={occupancy}
        hintsAvailable={hintsAvailable}
        available={available}
      />
    </div>
  );
}
