import type { Route } from "next";
import type { Metadata } from "next";
import Link from "next/link";
import { formatLocalDate } from "@/contracts/dates";
import { SOURCE_LABELS, STATUS_LABELS, type ReservationStatus } from "@/contracts/reservations";
import { authorize } from "@/modules/access";
import { Alert } from "@/ui/alert";
import { RecordHeader, SectionNav, DataTableFrame, StateLabel } from "@/ui/workspace";
import { StayStrip } from "../_components/stay-strip";
import styles from "../_components/records.module.css";
import { Button, buttonClass } from "@/ui/button";
import { ReservationSummaryPanel } from "../../asistente/_lib/panels";
import { getAssistantAvailability } from "../../asistente/_lib/services";
import { requireStaff } from "../../staff-context";
import { CapabilityNotice } from "../_lib/capability-notice";
import { missingCapabilities } from "../_lib/form-state";
import { loadRoomTypes } from "../_lib/load";
import { roomLookup, SegmentList } from "../_lib/segment-list";
import { currentSegments } from "../_lib/segments";
import { confirmWebBooking } from "./direct-booking-actions";

export const metadata: Metadata = { title: "Reserva" };

const CREATED_AT = new Intl.DateTimeFormat("es-CR", { dateStyle: "medium", timeStyle: "short" });

/** Statuses where staff can still change, move or cancel the booking. */
const EDITABLE: ReservationStatus[] = ["pending", "confirmed", "in_house"];

const RESULT_MESSAGES: Record<string, string> = {
  modificada: "Reserva modificada.",
  cancelada:
    "Reserva cancelada. No se emitió ningún reembolso; gestione cualquier devolución por separado.",
  asignada: "Asignación de habitación guardada.",
  repetida: "Esta solicitud ya se había guardado; no se aplicó dos veces.",
  confirmada: "Reserva web confirmada.",
};

export default async function ReservationPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ creada?: string; resultado?: string }>;
}) {
  const [{ id }, { creada, resultado }] = await Promise.all([params, searchParams]);
  const { actor, reservations } = await requireStaff();
  const [result, roomTypes] = await Promise.all([
    reservations.getReservation(id),
    loadRoomTypes(actor),
  ]);

  if (result.status !== "ok") {
    return (
      <div className="max-w-3xl space-y-4">
        <Alert tone="error" title="Reserva no disponible">
          {result.message}
        </Alert>
        <Link href="/calendario" className={buttonClass("secondary")}>
          Volver al calendario
        </Link>
      </div>
    );
  }
  const r = result.data;
  const rooms = roomLookup(
    roomTypes ?? [],
    r.items.map((i) => i.assignedRoom),
  );
  const canManage = authorize(actor, "reservations.manage");
  const editable = canManage && EDITABLE.includes(r.status);
  const missing = missingCapabilities(reservations);

  return (
    <div className={styles.workspace}>
      {creada === "1" ? <Alert tone="success">Reserva {r.code} creada.</Alert> : null}
      {creada === "repetida" ? (
        <Alert tone="info">
          Esta solicitud ya se había guardado; no se creó una reserva duplicada.
        </Alert>
      ) : null}
      {resultado && RESULT_MESSAGES[resultado] ? (
        <Alert tone={resultado === "repetida" ? "info" : "success"}>
          <span data-testid="mutation-result">{RESULT_MESSAGES[resultado]}</span>
        </Alert>
      ) : null}
      {resultado === "confirmacion-pendiente" ? (
        <Alert tone="error">
          No se pudo confirmar la reserva web. Revise el estado actual e intente de nuevo.
        </Alert>
      ) : null}
      <RecordHeader
        title={r.guest.fullName}
        eyebrow={`RECEPCIÓN / ${actor.property.name}`}
        back={{ href: "/reservas", label: "Reservas" }}
        description={
          <span>
            {[r.guest.email, r.guest.phone].filter(Boolean).join(" · ") || "Sin datos de contacto"}
          </span>
        }
        status={
          <StateLabel
            tone={
              r.status === "in_house"
                ? "information"
                : r.status === "confirmed"
                  ? "positive"
                  : "neutral"
            }
          >
            <span data-testid="reservation-status">{STATUS_LABELS[r.status]}</span>
          </StateLabel>
        }
        identity={<span data-testid="reservation-code">Reserva {r.code}</span>}
        reference={SOURCE_LABELS[r.source]}
        actions={
          <Link
            href={`/reservas/${r.id}/estadia`}
            className={buttonClass(editable ? "primary" : "secondary")}
          >
            {editable && r.status === "confirmed"
              ? "Registrar entrada"
              : editable && r.status === "in_house"
                ? "Registrar salida"
                : "Estadía y huéspedes"}
          </Link>
        }
      />
      <StayStrip reservation={r} rooms={rooms} />
      <SectionNav
        items={[
          { href: "#habitaciones", label: "Habitaciones" },
          { href: "#huesped", label: "Huésped" },
          { href: "#notas", label: "Notas" },
          { href: `/reservas/${r.id}/estadia` as Route, label: "Estadía e historial" },
          { href: `/folios/reserva/${r.id}` as Route, label: "Folios y saldo" },
        ]}
      />
      <div className="ui-record-grid">
        <div className="min-w-0">
          {editable ? (
            <nav aria-label="Acciones de la reserva" className="flex flex-wrap gap-2">
              {r.source === "direct_web" && r.status === "pending" ? (
                <form action={confirmWebBooking.bind(null, r.id, r.revision)}>
                  <Button type="submit">Confirmar reserva web</Button>
                </form>
              ) : null}
              {/* The reservation module only changes/cancels bookings before check-in. */}
              {r.status !== "in_house" ? (
                <>
                  <Link href={`/reservas/${r.id}/modificar`} className={buttonClass("secondary")}>
                    Modificar reserva
                  </Link>
                  <Link
                    href={`/reservas/${r.id}/cancelar`}
                    className={buttonClass("secondary", "text-red-700")}
                  >
                    Cancelar reserva
                  </Link>
                </>
              ) : null}
            </nav>
          ) : (
            <p className="text-sm text-stone-600">
              {canManage
                ? `La reserva está ${STATUS_LABELS[r.status].toLowerCase()}; ya no se puede modificar desde aquí.`
                : "Su rol solo permite consultar esta reserva."}
            </p>
          )}
          {editable ? <CapabilityNotice missing={missing} /> : null}

          <section id="huesped" className={styles.section}>
            <h2>Huésped principal</h2>
            <p className="mt-1" data-testid="guest-name">
              {r.guest.fullName}
            </p>
            <p className="text-sm text-stone-600">
              {[r.guest.email, r.guest.phone].filter(Boolean).join(" · ") ||
                "Sin datos de contacto"}
            </p>
            <p className="mt-2 flex flex-wrap gap-3 text-sm">
              <Link href={`/huespedes/${r.guest.id}`} className="text-brand-700 underline">
                Ver ficha e historial del huésped
              </Link>
              <Link href={`/reservas/${r.id}/estadia`} className="text-brand-700 underline">
                Estadía, acompañantes e historial de entrada/salida
              </Link>
            </p>
          </section>

          <section id="habitaciones" className={styles.section}>
            <h2 className="border-b border-stone-200 px-5 py-3 text-sm font-semibold">
              Habitaciones ({r.items.length})
            </h2>
            <DataTableFrame caption={`Habitaciones de la reserva ${r.code}`}>
              <thead className="text-left text-xs text-stone-500">
                <tr>
                  <th className="px-5 py-2 font-medium">#</th>
                  <th className="px-5 py-2 font-medium">Tipo</th>
                  <th className="px-5 py-2 font-medium">Llegada</th>
                  <th className="px-5 py-2 font-medium">Salida</th>
                  <th className="px-5 py-2 font-medium">Noches</th>
                  <th className="px-5 py-2 font-medium">Huéspedes</th>
                  <th className="px-5 py-2 font-medium">Habitación</th>
                  <th className="px-5 py-2 font-medium">Acciones</th>
                </tr>
              </thead>
              <tbody>
                {r.items.map((item, index) => {
                  const assigned = currentSegments(item).some((s) => s.roomId !== null);
                  return (
                    <tr
                      key={item.id}
                      className="border-t border-stone-100 align-top"
                      data-testid="stay-item-row"
                    >
                      <td className="px-5 py-2 text-stone-500">{index + 1}</td>
                      <td className="px-5 py-2">{item.roomTypeName}</td>
                      <td className="px-5 py-2">{formatLocalDate(item.arrival)}</td>
                      <td className="px-5 py-2">{formatLocalDate(item.departure)}</td>
                      <td className="px-5 py-2">{item.nights}</td>
                      <td className="px-5 py-2">
                        {item.adults} adulto(s){item.children ? `, ${item.children} niño(s)` : ""}
                      </td>
                      <td className="px-5 py-2">
                        <SegmentList
                          itemId={item.id}
                          segments={currentSegments(item)}
                          rooms={rooms}
                        />
                      </td>
                      <td className="px-5 py-2 text-right">
                        {editable ? (
                          <Link
                            href={`/reservas/${r.id}/asignar?item=${item.id}`}
                            className="whitespace-nowrap text-brand-700 underline"
                            aria-label={`${assigned ? "Mover" : "Asignar"} habitación ${index + 1} (${item.roomTypeName})`}
                          >
                            {assigned ? "Mover habitación" : "Asignar habitación"}
                          </Link>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </DataTableFrame>
          </section>

          <ReservationSummaryPanel
            reservationId={r.id}
            availability={await getAssistantAvailability()}
          />

          <section id="notas" className={styles.section}>
            <h2>Notas</h2>
            <p className="mt-1 whitespace-pre-wrap text-sm">
              {r.notes ?? "Sin notas de la reserva."}
            </p>
          </section>
        </div>
        <aside className={`${styles.surface} ${styles.rail}`} aria-label="Precio y origen">
          <section className="text-sm text-stone-600">
            <h2 className="text-sm font-semibold text-stone-900">Precio y saldo</h2>
            <p className="mt-1">
              Aquí no se muestran montos, impuestos ni saldos: se registran por moneda en los folios
              de la reserva. Cancelar una reserva nunca emite un reembolso automático.
            </p>
            <Link
              href={`/folios/reserva/${r.id}`}
              className="mt-2 inline-block text-brand-700 underline"
            >
              Ver folios y saldo
            </Link>
          </section>

          <section className="text-sm">
            <h2>Origen de la reserva</h2>
            <p>{SOURCE_LABELS[r.source]}</p>
            <p className="mt-2 text-stone-600">Creada {CREATED_AT.format(new Date(r.createdAt))}</p>
            <p className="mt-2">
              Moneda {r.currency} ·{" "}
              <span data-testid="reservation-revision">revisión {r.revision}</span>
            </p>
            <p className="mt-3 text-xs text-stone-600">
              El origen de la reserva no confirma la vigencia ni la cobertura de los datos de
              inventario.
            </p>
          </section>
          <div className="flex flex-wrap gap-2">
            <Link
              href={`/calendario?desde=${r.items[0]?.arrival ?? ""}`}
              className={buttonClass("secondary")}
            >
              Ver en el calendario
            </Link>
            <Link href="/reservas" className={buttonClass("ghost")}>
              Buscar reservas
            </Link>
          </div>
        </aside>
      </div>
    </div>
  );
}
