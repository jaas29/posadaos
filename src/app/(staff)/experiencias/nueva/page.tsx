import type { Metadata, Route } from "next";
import Link from "next/link";
import { formatLocalDate, localToday } from "@/contracts/dates";
import { STATUS_LABELS as RESERVATION_STATUS_LABELS } from "@/contracts/reservations";
import { authorize } from "@/modules/access";
import { KIND_LABELS, PRICING_LABELS } from "@/modules/experiences";
import { Alert } from "@/ui/alert";
import { buttonClass } from "@/ui/button";
import { Input } from "@/ui/field";
import { PageHeader, StateLabel } from "@/ui/workspace";
import styles from "../experiences.module.css";
import { money } from "../_lib/format";
import { ExperienceError } from "../_lib/presentation";
import { BookingForm } from "../_lib/forms";
import { requireExperienceStaff } from "../_lib/services";

export const metadata: Metadata = { title: "Nueva experiencia" };

export default async function NewExperiencePage({
  searchParams,
}: {
  searchParams: Promise<{ reserva?: string; q?: string }>;
}) {
  const { experiences, reservations, guests, actor } = await requireExperienceStaff();
  const { reserva, q = "" } = await searchParams;

  if (!authorize(actor, "operations.manage")) {
    return (
      <ExperienceError
        title="Nueva solicitud no disponible"
        message="Su rol no puede gestionar tours ni traslados en este hotel."
      />
    );
  }

  if (!reserva) {
    const found = q ? await reservations.searchReservations({ query: q, limit: 15 }) : null;
    return (
      <div className={`${styles.workspace} space-y-6`}>
        <PageHeader
          title="Nueva solicitud de experiencia"
          eyebrow="1 · Elegir estadía"
          back={{ href: "/experiencias", label: "Experiencias" }}
          description="Busque la reserva del huésped antes de elegir el servicio."
        />
        <form
          method="get"
          role="search"
          aria-label="Buscar reserva para la experiencia"
          className="flex flex-wrap items-end gap-3 border-y border-stone-200 py-5"
        >
          <label className="text-sm">
            <span className="mb-1 block font-medium">Código, nombre, correo o teléfono</span>
            <Input name="q" defaultValue={q} maxLength={200} className="w-full sm:w-80" />
          </label>
          <button className={buttonClass("secondary")} type="submit">
            Buscar reserva
          </button>
        </form>
        {found && found.status !== "ok" ? (
          <Alert tone="error">{found.message}</Alert>
        ) : found ? (
          found.data.reservations.length === 0 ? (
            <Alert>No se encontraron reservas.</Alert>
          ) : (
            <ul className="divide-y divide-stone-200 border-b border-stone-200">
              {found.data.reservations.map((r) => (
                <li
                  key={r.id}
                  className="flex flex-wrap items-center justify-between gap-4 py-5 text-sm"
                >
                  <span>
                    <strong className="block">{r.guest.fullName}</strong>
                    <span className="block mt-1">
                      {r.code} · {RESERVATION_STATUS_LABELS[r.status]}
                    </span>
                  </span>
                  <Link
                    href={`/experiencias/nueva?reserva=${r.id}` as Route}
                    className={buttonClass("secondary")}
                  >
                    Solicitar para {r.code}
                  </Link>
                </li>
              ))}
            </ul>
          )
        ) : null}
      </div>
    );
  }

  const [reservation, catalog, reservationGuests] = await Promise.all([
    reservations.getReservation(reserva),
    experiences.listCatalog({ activeOnly: true }),
    guests.listReservationGuests(reserva),
  ]);
  if (reservation.status !== "ok") {
    return <ExperienceError title="Reserva no disponible" message={reservation.message} />;
  }
  if (catalog.status !== "ok")
    return <ExperienceError title="Catálogo no disponible" message={catalog.message} />;
  const r = reservation.data;
  const arrivals = r.items.map((i) => i.arrival).sort();
  const departures = r.items.map((i) => i.departure).sort();
  const today = localToday(actor.property.timezone);
  const minDate = arrivals[0]! > today ? arrivals[0]! : today;
  const maxDate = departures[departures.length - 1]!;
  return (
    <div className={`${styles.workspace} space-y-6`}>
      <PageHeader
        title="Solicitar tour o traslado"
        eyebrow="2 · Preparar solicitud"
        back={{ href: "/experiencias/nueva", label: "Elegir otra reserva" }}
        description="El proveedor confirma por separado; registrar una solicitud no garantiza disponibilidad."
      />
      <section className={styles.section} aria-label="Estadía seleccionada">
        <h2>{r.guest.fullName}</h2>
        <p className="text-sm">
          Reserva {r.code} · {formatLocalDate(arrivals[0]!)} → {formatLocalDate(maxDate)}
        </p>
        <div className="mt-3">
          <StateLabel>{RESERVATION_STATUS_LABELS[r.status]}</StateLabel>
        </div>
      </section>
      {reservationGuests.status !== "ok" ? (
        <Alert tone="warning">
          No se pudieron consultar los huéspedes vinculados. Puede solicitar para toda la reserva.{" "}
          {reservationGuests.message}
        </Alert>
      ) : null}
      {catalog.data.length === 0 ? (
        <Alert>El catálogo no tiene servicios activos. Un propietario/a debe configurarlo.</Alert>
      ) : (
        <BookingForm
          idempotencyKey={crypto.randomUUID()}
          reservationId={r.id}
          minDate={minDate}
          maxDate={maxDate}
          items={catalog.data.map((i) => ({
            id: i.id,
            kind: i.kind,
            defaultPickup: i.defaultPickup,
            priceLabel: `${money(i.priceMinor, i.currency)} ${PRICING_LABELS[i.pricingUnit]}`,
            costLabel:
              i.supplierCostMinor === null
                ? "Costo no confirmado · comisión desconocida"
                : `${money(i.supplierCostMinor, i.currency)} ${PRICING_LABELS[i.pricingUnit]}`,
            capacity: i.capacity,
            supplierName: i.supplierName,

            label: `${KIND_LABELS[i.kind]} · ${i.name} · ${money(i.priceMinor, i.currency)} ${PRICING_LABELS[i.pricingUnit]} · ${i.supplierName}`,
          }))}
          guests={
            reservationGuests.status === "ok"
              ? reservationGuests.data.map((g) => ({ id: g.guestId, name: g.fullName }))
              : []
          }
        />
      )}
    </div>
  );
}
