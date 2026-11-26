import Link from "next/link";
import { RoomMarker, DataTableFrame } from "@/ui/workspace";
import styles from "./calendar.module.css";
import { DetailPanel } from "@/ui/detail-panel";
import { addDays, formatLocalDate, type LocalDate } from "@/contracts/dates";
import {
  STATUS_LABELS,
  type CalendarEntry,
  type CalendarRoomType,
  type CalendarView,
  type ReservationStatus,
} from "@/contracts/reservations";

const DAY_HEADER = new Intl.DateTimeFormat("es-CR", {
  weekday: "short",
  day: "numeric",
  timeZone: "UTC",
});
const MONTH_HEADER = new Intl.DateTimeFormat("es-CR", {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});
const SHORT_DATE = new Intl.DateTimeFormat("es-CR", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

const STATUS_STYLES: Record<ReservationStatus, string> = {
  pending: "border-dashed border-amber-500 bg-amber-50 text-amber-900",
  confirmed: "border-brand-600/40 bg-brand-100 text-brand-900",
  in_house: "border-sky-600/50 bg-sky-100 text-sky-900",
  checked_out: "border-stone-300 bg-stone-100 text-stone-600",
  cancelled: "border-stone-300 bg-stone-50 text-stone-500 line-through",
  no_show: "border-stone-300 bg-stone-50 text-stone-500",
};

/** Places entries in non-overlapping lanes so unassigned bookings never hide each other. */
export function lanes(entries: CalendarEntry[]): CalendarEntry[][] {
  const result: CalendarEntry[][] = [];
  for (const entry of [...entries].sort((a, b) => (a.arrival < b.arrival ? -1 : 1))) {
    const lane = result.find((l) =>
      l.every((e) => e.departure <= entry.arrival || e.arrival >= entry.departure),
    );
    if (lane) lane.push(entry);
    else result.push([entry]);
  }
  return result;
}

/** Segment position within the stay: a room move shows where the guest comes from/goes. */
export function segmentRole(entry: CalendarEntry): "whole" | "first" | "middle" | "last" {
  const startsLater = entry.arrival > entry.stayArrival;
  const endsEarlier = entry.departure < entry.stayDeparture;
  if (startsLater && endsEarlier) return "middle";
  if (startsLater) return "last";
  if (endsEarlier) return "first";
  return "whole";
}

function entryLabel(entry: CalendarEntry, roomCode: string | undefined) {
  const role = segmentRole(entry);
  const segment =
    role === "whole"
      ? ""
      : ` · tramo ${formatLocalDate(entry.arrival, SHORT_DATE)} → ${formatLocalDate(entry.departure, SHORT_DATE)} (cambio de habitación)`;
  return `${entry.guestName} ${STATUS_LABELS[entry.status]} · ${entry.externalSource ? "Copia API Cloudbeds" : "PosadaOS"} · ${entry.code} · ${roomCode ?? "sin asignar"} · ${formatLocalDate(entry.stayArrival)} → ${formatLocalDate(entry.stayDeparture)}${segment}`;
}

function EntryBar({
  entry,
  nights,
  roomCode,
}: {
  entry: CalendarEntry;
  nights: LocalDate[];
  roomCode?: string;
}) {
  const first = nights[0]!;
  const end = addDays(nights[nights.length - 1]!, 1);
  const start = Math.max(0, nights.indexOf(entry.arrival < first ? first : entry.arrival));
  const stop = entry.departure >= end ? nights.length : nights.indexOf(entry.departure);
  const role = segmentRole(entry);
  const label = entryLabel(entry, roomCode);
  return (
    <Link
      href={
        entry.externalSource
          ? `/cloudbeds/${entry.reservationId}`
          : `/reservas/${entry.reservationId}`
      }
      style={{ gridColumn: `${start + 2} / ${stop + 2}`, gridRow: 1 }}
      className={`${styles.bar} ${STATUS_STYLES[entry.status]}`}
      title={label}
      aria-label={label}
      data-testid="calendar-entry"
      data-code={entry.code}
      data-status={entry.status}
      data-segment={role}
    >
      {role === "last" || role === "middle" ? <span aria-hidden>↪ </span> : null}
      <span className="block truncate font-semibold">{entry.guestName}</span>{" "}
      <span className="block truncate text-[12px]">
        {STATUS_LABELS[entry.status]} · {entry.externalSource ? "Copia API Cloudbeds" : "PosadaOS"}{" "}
        · {entry.code}
      </span>
      {role === "first" || role === "middle" ? <span aria-hidden> ↦</span> : null}
    </Link>
  );
}

function Row({
  label,
  sublabel,
  nights,
  entries,
  roomCode,
  testId,
}: {
  label: string;
  sublabel?: string;
  nights: LocalDate[];
  entries: CalendarEntry[];
  roomCode?: string;
  testId?: string;
}) {
  return (
    <div
      className="grid min-h-[78px] border-b border-stone-200"
      style={{ gridTemplateColumns: `10rem repeat(${nights.length}, minmax(6.5rem, 1fr))` }}
      data-testid={testId}
    >
      <div
        className="sticky left-0 z-20 border-r border-stone-200 bg-white px-3 py-2 text-sm"
        style={{ gridRow: 1, gridColumn: 1 }}
      >
        {roomCode ? <RoomMarker code={roomCode} /> : <span className="font-medium">{label}</span>}
        {sublabel ? <span className="ml-1 text-xs text-stone-500">{sublabel}</span> : null}
      </div>
      {nights.map((night, i) => (
        <div
          key={night}
          aria-hidden
          className="border-r border-stone-100"
          style={{ gridRow: 1, gridColumn: i + 2 }}
        />
      ))}
      {entries.map((entry) => (
        <EntryBar
          key={`${entry.stayItemId}:${entry.arrival}`}
          entry={entry}
          nights={nights}
          roomCode={roomCode}
        />
      ))}
    </div>
  );
}

function TypeSection({
  type,
  nights,
  entries,
}: {
  type: CalendarRoomType;
  nights: LocalDate[];
  entries: CalendarEntry[];
}) {
  const unassigned = lanes(entries.filter((e) => e.roomTypeId === type.id && e.roomId === null));
  return (
    <section aria-label={type.name}>
      <div
        className="grid border-b border-stone-200 bg-stone-100"
        style={{ gridTemplateColumns: `10rem repeat(${nights.length}, minmax(6.5rem, 1fr))` }}
      >
        <div className="sticky left-0 z-20 bg-stone-100 px-3 py-1.5 text-sm font-semibold">
          {type.name}
          <span className="ml-1 text-xs font-normal text-stone-600">máx. {type.maxOccupancy}</span>
        </div>
        {nights.map((night) => {
          const available = type.availability[night];
          return (
            <div
              key={night}
              className={`py-1.5 text-center text-xs ${available === 0 ? "font-semibold text-red-700" : "text-stone-600"}`}
              title={
                available === undefined
                  ? "Disponibilidad sin verificar en Cloudbeds"
                  : `${available} disponible(s) el ${formatLocalDate(night)}`
              }
              data-testid={`availability-${type.code}-${night}`}
            >
              {available ?? "Sin verificar"}
            </div>
          );
        })}
      </div>
      {type.rooms.map((room) => (
        <Row
          key={room.id}
          label={room.code}
          sublabel={room.name}
          nights={nights}
          entries={entries.filter((e) => e.roomId === room.id)}
          roomCode={room.code}
          testId={`room-row-${room.code}`}
        />
      ))}
      {(unassigned.length ? unassigned : [[]]).map((lane, i) => (
        <Row
          key={`unassigned-${i}`}
          label={i === 0 ? "Sin asignar" : ""}
          sublabel={i === 0 ? `(${unassigned.flat().length})` : undefined}
          nights={nights}
          entries={lane}
          testId={`unassigned-${type.code}`}
        />
      ))}
    </section>
  );
}

/** Room/date grid: one row per physical room plus lanes for unassigned bookings. */
export function CalendarGrid({
  view,
  entries,
  today,
}: {
  view: CalendarView;
  entries: CalendarEntry[];
  today: LocalDate;
}) {
  return (
    <div
      className={styles.timetable}
      role="region"
      aria-label="Calendario por habitación y fecha"
      tabIndex={0}
    >
      <div className="min-w-max">
        <div
          className="sticky top-0 z-30 grid border-b border-stone-200 bg-white"
          style={{
            gridTemplateColumns: `10rem repeat(${view.nights.length}, minmax(6.5rem, 1fr))`,
          }}
        >
          <div className="sticky left-0 z-20 bg-white px-3 py-2 text-xs text-stone-500">
            {capitalize(MONTH_HEADER.format(new Date(`${view.range.from}T00:00:00Z`)))}
          </div>
          {view.nights.map((night) => (
            <div
              key={night}
              className={`py-2 text-center text-xs capitalize ${night === today ? "font-semibold text-brand-700" : "text-stone-600"}`}
            >
              {DAY_HEADER.format(new Date(`${night}T00:00:00Z`))}
            </div>
          ))}
        </div>
        {view.roomTypes.map((type) => (
          <TypeSection key={type.id} type={type} nights={view.nights} entries={entries} />
        ))}
        {lanes(entries.filter((e) => !view.roomTypes.some((t) => t.id === e.roomTypeId))).map(
          (lane, i) => (
            <Row
              key={`unmapped-${i}`}
              label="Sin correspondencia"
              sublabel="Cloudbeds · sin asignar"
              nights={view.nights}
              entries={lane}
              testId="unmapped-room"
            />
          ),
        )}
      </div>
      {entries.length === 0 ? (
        <p className="border-t border-stone-200 px-4 py-6 text-center text-sm text-stone-600">
          No hay reservas en este rango de fechas.
        </p>
      ) : null}
    </div>
  );
}

/**
 * Keyboard-friendly list of the stays in range with visible open/assign/move controls,
 * so no action depends on pointing at the grid.
 */
export function StayList({
  view,
  entries,
  canManage,
}: {
  view: CalendarView;
  entries: CalendarEntry[];
  canManage: boolean;
}) {
  const typeNames = new Map(view.roomTypes.map((t) => [t.id, t.name]));
  const roomCodes = new Map(view.roomTypes.flatMap((t) => t.rooms.map((r) => [r.id, r.code])));
  const stays = new Map<string, CalendarEntry[]>();
  for (const entry of entries) {
    stays.set(entry.stayItemId, [...(stays.get(entry.stayItemId) ?? []), entry]);
  }
  const rows = [...stays.values()]
    .map((segments) => segments.sort((a, b) => (a.arrival < b.arrival ? -1 : 1)))
    .sort((a, b) => {
      const unassignedA = a.some((s) => s.roomId === null) ? 0 : 1;
      const unassignedB = b.some((s) => s.roomId === null) ? 0 : 1;
      return unassignedA - unassignedB || (a[0]!.stayArrival < b[0]!.stayArrival ? -1 : 1);
    });
  if (rows.length === 0) return null;

  return (
    <section
      aria-labelledby="stay-list-heading"
      className="rounded-lg border border-stone-200 bg-white"
    >
      <h2
        id="stay-list-heading"
        className="border-b border-stone-200 px-4 py-3 text-sm font-semibold"
      >
        Estadías en el rango ({rows.length}) · sin asignar primero
      </h2>
      <div data-testid="stay-list">
        <DataTableFrame
          caption="Estadías del rango · sin asignar primero"
          className={styles.stayList}
        >
          <thead className="text-left text-xs text-stone-500">
            <tr>
              <th className="px-4 py-2 font-medium">Reserva</th>
              <th className="px-4 py-2 font-medium">Huésped</th>
              <th className="px-4 py-2 font-medium">Tipo</th>
              <th className="px-4 py-2 font-medium">Estadía</th>
              <th className="px-4 py-2 font-medium">Habitación</th>
              <th className="px-4 py-2 font-medium">Estado</th>
              <th className="px-4 py-2 font-medium">
                <span className="sr-only">Acciones</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((segments) => {
              const e = segments[0]!;
              const assigned = segments.some((s) => s.roomId !== null);
              return (
                <tr
                  key={e.stayItemId}
                  className="border-t border-stone-100 align-top"
                  data-testid="stay-row"
                  data-code={e.code}
                  data-assigned={assigned ? "si" : "no"}
                >
                  <td className="px-4 py-2 font-medium">{e.code}</td>
                  <td className="px-4 py-2">{e.guestName}</td>
                  <td className="px-4 py-2">
                    {typeNames.get(e.roomTypeId) ?? "Sin correspondencia local"}
                  </td>
                  <td className="px-4 py-2">
                    {formatLocalDate(e.stayArrival, SHORT_DATE)} →{" "}
                    {formatLocalDate(e.stayDeparture, SHORT_DATE)}
                  </td>
                  <td className="px-4 py-2">
                    {segments.map((s) => (
                      <span key={s.arrival} className="block">
                        {s.roomId ? (roomCodes.get(s.roomId) ?? "?") : "Sin asignar"}
                        {segments.length > 1 ? (
                          <span className="text-xs text-stone-500">
                            {" "}
                            ({formatLocalDate(s.arrival, SHORT_DATE)} →{" "}
                            {formatLocalDate(s.departure, SHORT_DATE)})
                          </span>
                        ) : null}
                      </span>
                    ))}
                  </td>
                  <td className="px-4 py-2">{STATUS_LABELS[e.status]}</td>
                  <td className="space-x-3 whitespace-nowrap px-4 py-2 text-right">
                    <Link
                      href={
                        e.externalSource
                          ? `/cloudbeds/${e.reservationId}`
                          : `/reservas/${e.reservationId}`
                      }
                      className="text-brand-700 underline"
                      aria-label={`Abrir reserva ${e.code}`}
                    >
                      Abrir
                    </Link>
                    <DetailPanel
                      title={`Reserva ${e.code}`}
                      href={
                        e.externalSource
                          ? `/cloudbeds/${e.reservationId}`
                          : `/reservas/${e.reservationId}`
                      }
                    >
                      <p className="font-semibold">
                        {e.guestName} · {STATUS_LABELS[e.status]}
                      </p>
                      <p>
                        {formatLocalDate(e.stayArrival)} → {formatLocalDate(e.stayDeparture)}
                      </p>
                      <p>
                        {typeNames.get(e.roomTypeId)} · {e.adults} adultos, {e.children} niños
                      </p>
                      <ul>
                        {segments.map((s) => (
                          <li key={s.arrival}>
                            {s.roomId ? roomCodes.get(s.roomId) : "Sin asignar"}:{" "}
                            {formatLocalDate(s.arrival)} → {formatLocalDate(s.departure)}
                          </li>
                        ))}
                      </ul>
                      {e.externalSource ? (
                        <p>
                          Cloudbeds: copia de recepción; disponibilidad sin verificar. Las
                          modificaciones se realizan en Cloudbeds.
                        </p>
                      ) : null}
                    </DetailPanel>
                    {canManage && !e.externalSource ? (
                      <Link
                        href={`/reservas/${e.reservationId}/asignar?item=${e.stayItemId}`}
                        className="text-brand-700 underline"
                        aria-label={`${assigned ? "Mover" : "Asignar"} habitación de ${e.code}`}
                      >
                        {assigned ? "Mover" : "Asignar"}
                      </Link>
                    ) : null}
                    {canManage && !e.externalSource ? (
                      <Link
                        href={`/reservas/${e.reservationId}/modificar`}
                        className="text-brand-700 underline"
                        aria-label={`Modificar reserva ${e.code}`}
                      >
                        Modificar
                      </Link>
                    ) : null}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </DataTableFrame>
      </div>
    </section>
  );
}
