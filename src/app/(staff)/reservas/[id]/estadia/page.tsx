import type { Metadata } from "next";
import Link from "next/link";
import { formatLocalDate } from "@/contracts/dates";
import { STATUS_LABELS } from "@/contracts/reservations";
import { authorize } from "@/modules/access";
import { Alert } from "@/ui/alert";
import { RecordHeader, SectionNav, StateLabel } from "@/ui/workspace";
import { StayStrip } from "../../_components/stay-strip";
import styles from "../../_components/records.module.css";
import type { Route } from "next";
import { buttonClass } from "@/ui/button";
import { Input } from "@/ui/field";
import { requireGuestStaff } from "../../../huespedes/_lib/services";
import { loadRoomTypes } from "../../_lib/load";
import { roomLookup } from "../../_lib/segment-list";
import { CheckInForm, CheckOutForm, GuestLinkForm } from "./stay-forms";
import { READINESS_LABELS } from "./stay-format";

export const metadata: Metadata = { title: "Estadía" };

const RESULTS: Record<string, string> = {
  entrada: "Entrada registrada. La reserva está en casa.",
  salida: "Salida registrada. Se creó la necesidad de limpieza de la habitación.",
  vinculado: "Huésped vinculado a la reserva.",
  desvinculado: "Huésped quitado de la reserva; el vínculo anterior queda en el historial.",
  "sin-cambios": "El huésped ya estaba vinculado; no se creó un duplicado.",
  repetida: "Esta solicitud ya se había guardado; no se aplicó dos veces.",
};

const EVENT_LABELS = { check_in: "Entrada", check_out: "Salida" } as const;
const WHEN = new Intl.DateTimeFormat("es-CR", { dateStyle: "medium", timeStyle: "short" });

export default async function StayPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ resultado?: string; huesped?: string; creado?: string }>;
}) {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const { actor, reservations, guests, stays } = await requireGuestStaff();
  const [reservation, status, linkedGuests, roomTypes] = await Promise.all([
    reservations.getReservation(id),
    stays.getStayStatus(id),
    guests.listReservationGuests(id),
    loadRoomTypes(actor),
  ]);
  if (reservation.status !== "ok") {
    return (
      <div className="max-w-3xl space-y-4">
        <Alert tone="error" title="Reserva no disponible">
          {reservation.message}
        </Alert>
        <Link href="/calendario" className={buttonClass("secondary")}>
          Volver al calendario
        </Link>
      </div>
    );
  }
  const r = reservation.data;
  const canManage = authorize(actor, "reservations.manage");
  const rooms = roomLookup(
    roomTypes ?? [],
    r.items.map((i) => i.assignedRoom),
  );
  const roomCodes = Object.fromEntries([...rooms].map(([roomId, room]) => [roomId, room.code]));
  const common = { reservationId: r.id, revision: r.revision, idempotencyKey: crypto.randomUUID() };
  const searchText = (query.huesped ?? "").trim().slice(0, 200);
  const found =
    searchText.length >= 2 ? await guests.searchGuests({ query: searchText, limit: 10 }) : null;
  const linkedIds = new Set(
    linkedGuests.status === "ok" ? linkedGuests.data.map((g) => g.guestId) : [],
  );
  const firstArrival = r.items.reduce(
    (min, i) => (i.arrival < min ? i.arrival : min),
    r.items[0]!.arrival,
  );
  const lastDeparture = r.items.reduce(
    (max, i) => (i.departure > max ? i.departure : max),
    r.items[0]!.departure,
  );

  const blockers: string[] = [];
  if (status.status === "ok") {
    if (status.data.today < firstArrival) {
      blockers.push(
        `La llegada es el ${formatLocalDate(firstArrival)}; hoy es ${formatLocalDate(status.data.today)}.`,
      );
    }
    if (status.data.today >= lastDeparture) blockers.push("La fecha de salida ya llegó o pasó.");
    if (status.data.unassignedItems > 0) {
      blockers.push(
        `${status.data.unassignedItems} habitación(es) sin asignar para toda la estadía. Asígnelas antes de registrar la entrada.`,
      );
    }
  }

  return (
    <div className={styles.workspace}>
      {query.resultado && RESULTS[query.resultado] ? (
        <Alert
          tone={
            query.resultado === "repetida" || query.resultado === "sin-cambios" ? "info" : "success"
          }
        >
          <span data-testid="stay-result">{RESULTS[query.resultado]}</span>
        </Alert>
      ) : null}
      <RecordHeader
        title={r.guest.fullName}
        eyebrow="ESTADÍA / RECEPCIÓN"
        back={{ href: `/reservas/${r.id}` as Route, label: `Reserva ${r.code}` }}
        description={`${formatLocalDate(firstArrival)} → ${formatLocalDate(lastDeparture)} · revisión ${r.revision} · ${actor.property.name}`}
        identity={`Estadía · ${r.code}`}
        status={
          <StateLabel tone={r.status === "in_house" ? "information" : "neutral"}>
            <span data-testid="stay-status">{STATUS_LABELS[r.status]}</span>
          </StateLabel>
        }
      />
      <StayStrip reservation={r} rooms={rooms} />
      <SectionNav
        items={[
          { href: "#transicion", label: "Entrada / salida" },
          { href: "#acompanantes", label: "Huéspedes" },
          { href: "#historial", label: "Historial" },
          { href: `/folios/reserva/${r.id}` as Route, label: "Folios y saldo" },
        ]}
      />

      {status.status !== "ok" ? (
        <Alert tone="error" title="No se pudo leer el estado de la estadía">
          {status.message}
        </Alert>
      ) : (
        <section id="transicion" className={styles.section}>
          {!canManage ? (
            <p className="text-sm text-stone-600">Su rol solo permite consultar esta estadía.</p>
          ) : r.status === "confirmed" ? (
            <CheckInForm
              common={common}
              rooms={status.data.rooms}
              roomCodes={roomCodes}
              blockers={blockers}
            />
          ) : r.status === "in_house" ? (
            <CheckOutForm
              common={common}
              folios={status.data.folios}
              settlement={status.data.settlement}
              canOverride={status.data.canOverrideSettlement}
              earlyDeparture={status.data.today < lastDeparture}
            />
          ) : (
            <p className="text-sm text-stone-600" data-testid="no-transition">
              {r.status === "checked_out"
                ? "La salida ya está registrada."
                : `La reserva está ${STATUS_LABELS[r.status].toLowerCase()}; no admite entrada ni salida.`}
            </p>
          )}
          <Link
            href={`/folios/reserva/${r.id}`}
            className="mt-3 inline-block text-sm text-brand-700 underline"
          >
            Ver folios y saldo de la reserva
          </Link>
        </section>
      )}

      <section
        id="acompanantes"
        className={`${styles.section} text-sm`}
        aria-labelledby="guests-heading"
      >
        <h2 id="guests-heading" className="font-semibold">
          Huéspedes de la reserva
        </h2>
        {linkedGuests.status !== "ok" ? (
          <Alert tone="error">{linkedGuests.message}</Alert>
        ) : (
          <ul className="mt-2 space-y-2" data-testid="reservation-guests">
            {linkedGuests.data.map((g) => (
              <li
                key={g.guestId}
                className="flex flex-wrap items-end justify-between gap-2"
                data-guest-id={g.guestId}
              >
                <span>
                  <Link href={`/huespedes/${g.guestId}`} className="text-brand-700 underline">
                    {g.fullName}
                  </Link>{" "}
                  <span className="text-xs text-stone-500">
                    {g.role === "primary" ? "principal" : "acompañante"} · ID{" "}
                    {g.guestId.slice(0, 8)}
                  </span>
                </span>
                {canManage && g.role === "additional" ? (
                  <GuestLinkForm
                    common={common}
                    guestId={g.guestId}
                    linked={false}
                    label="Quitar de la reserva"
                  />
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {canManage ? (
          <div className="mt-4 space-y-2 border-t border-stone-100 pt-3">
            <form
              method="get"
              role="search"
              aria-label="Buscar huésped para vincular"
              className="flex flex-wrap items-end gap-2"
            >
              <label className="text-xs">
                <span className="block text-stone-600">
                  Agregar acompañante: nombre, correo o teléfono
                </span>
                <Input
                  name="huesped"
                  defaultValue={searchText}
                  className="w-full sm:w-72"
                  minLength={2}
                />
              </label>
              <button type="submit" className={buttonClass("secondary")}>
                Buscar
              </button>
              <Link href={`/huespedes/nuevo?reserva=${r.id}`} className={buttonClass("ghost")}>
                Crear huésped nuevo
              </Link>
            </form>
            {found && found.status !== "ok" ? <Alert tone="error">{found.message}</Alert> : null}
            {found && found.status === "ok" ? (
              found.data.guests.length === 0 ? (
                <p className="text-stone-600">Sin resultados para «{searchText}».</p>
              ) : (
                <ul className="space-y-2" data-testid="guest-candidates">
                  {found.data.guests.map((g) => (
                    <li
                      key={g.id}
                      className={`flex flex-wrap items-end justify-between gap-2 rounded-md p-2 ${query.creado === g.id ? "bg-brand-50" : ""}`}
                      data-guest-id={g.id}
                    >
                      <span>
                        {g.fullName}{" "}
                        <span className="text-xs text-stone-500">
                          {[g.email, g.phone].filter(Boolean).join(" · ") || "sin contacto"} · ID{" "}
                          {g.id.slice(0, 8)}
                        </span>
                      </span>
                      {linkedIds.has(g.id) ? (
                        <span className="text-xs text-stone-500">Ya vinculado</span>
                      ) : (
                        <GuestLinkForm
                          common={common}
                          guestId={g.id}
                          linked
                          label={`Vincular a ${g.fullName}`}
                        />
                      )}
                    </li>
                  ))}
                </ul>
              )
            ) : null}
          </div>
        ) : null}
      </section>

      {status.status === "ok" ? (
        <section id="historial" className={`${styles.section} text-sm`}>
          <h2 className="font-semibold">Historial de la estadía</h2>
          {status.data.events.length === 0 ? (
            <p className="mt-1 text-stone-600">Sin entradas ni salidas registradas.</p>
          ) : (
            <ul className="mt-2 space-y-1" data-testid="stay-events">
              {status.data.events.map((e) => (
                <li key={e.occurredAt}>
                  <span className="font-medium">{EVENT_LABELS[e.action]}</span> ·{" "}
                  {WHEN.format(new Date(e.occurredAt))} (día local {formatLocalDate(e.localDate)})
                  {e.reason ? <span className="text-stone-600"> · motivo: {e.reason}</span> : null}
                </li>
              ))}
            </ul>
          )}
          {status.data.turnoverNeeds.length ? (
            <ul className="mt-2 space-y-1 text-stone-600" data-testid="turnover-needs">
              {status.data.turnoverNeeds.map((n) => (
                <li key={n.roomId}>
                  Limpieza de {roomCodes[n.roomId] ?? "habitación"} desde{" "}
                  {formatLocalDate(n.neededFrom)}:{" "}
                  {n.resolved ? "resuelta" : `pendiente (${READINESS_LABELS.dirty.toLowerCase()})`}
                </li>
              ))}
            </ul>
          ) : null}
          <Link href="/operaciones" className="mt-3 inline-block text-brand-700 underline">
            Ver limpieza y mantenimiento
          </Link>
        </section>
      ) : null}

      <Link href={`/reservas/${r.id}`} className={buttonClass("secondary")}>
        Volver a la reserva
      </Link>
    </div>
  );
}
