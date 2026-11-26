import type { Metadata, Route } from "next";
import Link from "next/link";
import { formatLocalDate, parseLocalDate } from "@/contracts/dates";
import { KIND_LABELS, STATUS_LABELS, type ExperienceBooking } from "@/modules/experiences";
import { Alert } from "@/ui/alert";
import { buttonClass } from "@/ui/button";
import { PageHeader, StateLabel } from "@/ui/workspace";
import styles from "../../experiences.module.css";
import { money } from "../../_lib/format";
import { ExperienceError } from "../../_lib/presentation";
import { PrintButton } from "../../_lib/forms";
import { requireExperienceStaff } from "../../_lib/services";

export const metadata: Metadata = { title: "Itinerario del huésped" };

function ItineraryRow({ b }: { b: ExperienceBooking }) {
  const pending = b.status === "requested";
  return (
    <li className="break-inside-avoid" data-testid="itinerary-item" data-status={b.status}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <p className="font-semibold">
          {formatLocalDate(parseLocalDate(b.serviceDate))} · {b.startTime || "Hora por confirmar"} ·{" "}
          {b.itemName}
        </p>
        <StateLabel tone={pending ? "attention" : "positive"}>
          {pending ? "Pendiente de confirmación del proveedor" : STATUS_LABELS[b.status]}
        </StateLabel>
      </div>
      <dl className="mt-4 grid grid-cols-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
        <div>
          <dt className="inline text-stone-500">Tipo: </dt>
          <dd className="inline">{KIND_LABELS[b.kind]}</dd>
        </div>
        <div>
          <dt className="inline text-stone-500">Personas: </dt>
          <dd className="inline">{b.pax}</dd>
        </div>
        <div>
          <dt className="inline text-stone-500">Recogida: </dt>
          <dd className="inline">
            {b.pickupLocation ?? "Por confirmar"}
            {b.pickupTime ? ` a las ${b.pickupTime}` : " · Hora por confirmar"}
          </dd>
        </div>
        {b.flightNumber ? (
          <div>
            <dt className="inline text-stone-500">Vuelo: </dt>
            <dd className="inline">{b.flightNumber}</dd>
          </div>
        ) : null}
        <div>
          <dt className="inline text-stone-500">Operador: </dt>
          <dd className="inline">
            {b.supplierName}
            {b.supplierReference ? ` · Ref. ${b.supplierReference}` : ""}
          </dd>
        </div>
        <div>
          <dt className="inline text-stone-500">Precio: </dt>
          <dd className="inline">{money(b.totalMinor, b.currency)}</dd>
        </div>
        {b.guestName ? (
          <div>
            <dt className="inline text-stone-500">Huésped: </dt>
            <dd className="inline">{b.guestName}</dd>
          </div>
        ) : null}
        {b.notes ? (
          <div className="sm:col-span-2 print:hidden" data-testid="staff-itinerary-notes">
            <dt className="inline text-stone-500">Notas del personal: </dt>
            <dd className="inline">{b.notes}</dd>
          </div>
        ) : null}
      </dl>
      {pending ? (
        <p className="mt-2 text-xs text-amber-900">
          Aún no está confirmado: el operador no ha garantizado este cupo.
        </p>
      ) : null}
    </li>
  );
}

export default async function ItineraryPage({
  params,
}: {
  params: Promise<{ reservationId: string }>;
}) {
  const { reservationId } = await params;
  const { experiences, actor } = await requireExperienceStaff();
  const result = await experiences.getItinerary(reservationId);
  if (result.status !== "ok") {
    return <ExperienceError title="Itinerario no disponible" message={result.message} />;
  }
  const { reservation, bookings } = result.data;
  const active = bookings.filter((b) => b.status === "requested" || b.status === "confirmed");
  const closed = bookings.filter((b) => b.status === "declined" || b.status === "cancelled");
  const arrival = reservation.items.map((i) => i.arrival).sort()[0];
  const departure = reservation.items
    .map((i) => i.departure)
    .sort()
    .at(-1);
  return (
    <div
      className={`${styles.workspace} mx-auto max-w-4xl space-y-6`}
      data-testid="itinerary"
      data-experience-itinerary
    >
      <PageHeader
        title={`Itinerario de ${reservation.guest.fullName}`}
        eyebrow={actor.property.name}
        description={`Reserva ${reservation.code}${arrival && departure ? ` · ${formatLocalDate(arrival)} → ${formatLocalDate(departure)}` : ""}`}
        actions={
          <div className="flex flex-wrap gap-2 print:hidden">
            <Link
              href={`/experiencias/nueva?reserva=${reservation.id}` as Route}
              className={buttonClass("secondary")}
            >
              Agregar experiencia
            </Link>
            <PrintButton />
          </div>
        }
      />
      {active.length === 0 ? (
        <Alert>No hay tours ni traslados en este itinerario.</Alert>
      ) : (
        <ol className={styles.agenda}>
          {active.map((b) => (
            <ItineraryRow key={b.id} b={b} />
          ))}
        </ol>
      )}
      <p className="text-xs text-stone-500">
        Horarios en hora local del hotel ({actor.property.timezone}). Los servicios pendientes se
        confirman con el operador antes de la fecha.
      </p>
      {closed.length ? (
        <section className="space-y-2 print:hidden">
          <h2 className="text-sm font-semibold text-stone-600">
            Canceladas o rechazadas (solo personal)
          </h2>
          <ul className="space-y-1 text-sm text-stone-600">
            {closed.map((b) => (
              <li key={b.id}>
                <Link href={`/experiencias/${b.id}` as Route} className="underline">
                  {b.itemName}
                </Link>{" "}
                · {formatLocalDate(parseLocalDate(b.serviceDate))} · {STATUS_LABELS[b.status]}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
