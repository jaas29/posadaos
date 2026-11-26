// Turns the calendar, room readiness and balances into what reception needs today.
// Pure: no I/O, so every rule is unit-tested. Hotel nights are [arrival, departure).
import type { LocalDate } from "@/contracts/dates";
import type { CalendarEntry, CalendarView, ReservationStatus } from "@/contracts/reservations";

export type RoomReadiness = "clean" | "dirty" | "unknown" | "out_of_service";
export type RoomState = "ready" | "dirty" | "unknown" | "occupied" | "out_of_service";

export const ROOM_STATE_LABELS: Record<RoomState, string> = {
  ready: "Lista",
  dirty: "Sucia",
  unknown: "Sin dato",
  occupied: "Ocupada",
  out_of_service: "Fuera de servicio",
};

export interface DayRow {
  stayItemId: string;
  reservationId: string;
  code: string;
  guestName: string;
  status: ReservationStatus;
  roomId: string | null;
  /** Room code, or null when the stay has no room assigned yet. */
  roomCode: string | null;
  /** Read-only copy from Cloudbeds: changes happen there, not here. */
  external: boolean;
  roomTypeName: string;
  roomState: RoomState | null;
  arrival: LocalDate;
  departure: LocalDate;
  nights: number;
  people: number;
  done: boolean;
}

export interface DayRoom {
  id: string;
  code: string;
  state: RoomState;
  reservationId: string | null;
  /** Guest arriving today, if any: decides cleaning priority. */
  arrivingGuest: string | null;
}

export interface Day {
  arrivals: DayRow[];
  departures: DayRow[];
  inHouse: DayRow[];
  rooms: DayRoom[];
  /** Rooms marked dirty, the ones receiving guests today first. */
  toClean: DayRoom[];
  occupiedTonight: number;
  totalRooms: number;
}

export type { CalendarEntry };

function nightsBetween(arrival: LocalDate, departure: LocalDate): number {
  return Math.round((Date.parse(departure) - Date.parse(arrival)) / 86_400_000);
}

export function buildDay(
  view: CalendarView,
  today: LocalDate,
  readiness: ReadonlyMap<string, RoomReadiness>,
): Day {
  const roomCodes = new Map<string, string>();
  const typeNames = new Map<string, string>();
  for (const type of view.roomTypes) {
    typeNames.set(type.id, type.name);
    for (const room of type.rooms) roomCodes.set(room.id, room.code);
  }

  // Current nights are half-open; checkout uses the segment holding the prior night.
  // Sort before grouping so even malformed/overlapping input never depends on query order.
  const bySegment = new Map<string, CalendarEntry>();
  const sorted = [...view.entries].sort(
    (a, b) =>
      a.arrival.localeCompare(b.arrival) ||
      a.departure.localeCompare(b.departure) ||
      (a.roomId ?? "").localeCompare(b.roomId ?? ""),
  );
  for (const entry of sorted) {
    const current = entry.arrival <= today && today < entry.departure;
    const checkout =
      entry.stayDeparture === today && entry.arrival < today && today <= entry.departure;
    if (current || checkout) bySegment.set(entry.stayItemId, entry);
  }
  const entries = [...new Set(view.entries.map((e) => e.stayItemId))].flatMap(
    (id) => bySegment.get(id) ?? [],
  );

  const occupiedRooms = new Map<string, string>();
  for (const e of entries) {
    if (e.roomId && e.status === "in_house") occupiedRooms.set(e.roomId, e.reservationId);
  }
  const stateOf = (roomId: string): RoomState => {
    const value = readiness.get(roomId) ?? "unknown";
    if (value === "out_of_service") return "out_of_service";
    if (occupiedRooms.has(roomId)) return "occupied";
    return value === "clean" ? "ready" : value;
  };

  const toRow = (e: CalendarEntry, done: boolean): DayRow => ({
    stayItemId: e.stayItemId,
    reservationId: e.reservationId,
    code: e.code,
    guestName: e.guestName,
    status: e.status,
    roomId: e.roomId,
    roomCode: e.roomId ? (roomCodes.get(e.roomId) ?? null) : (e.externalRoomLabel ?? null),
    external: e.externalSource === "cloudbeds",
    roomTypeName: typeNames.get(e.roomTypeId) ?? "",
    roomState: e.roomId ? stateOf(e.roomId) : null,
    arrival: e.stayArrival,
    departure: e.stayDeparture,
    nights: nightsBetween(e.stayArrival, e.stayDeparture),
    people: e.adults + e.children,
    done,
  });

  const arrivals = entries
    .filter(
      (e) =>
        e.stayArrival === today &&
        (e.status === "pending" || e.status === "confirmed" || e.status === "in_house"),
    )
    .map((e) => toRow(e, e.status === "in_house"));
  const departures = entries
    .filter(
      (e) => e.stayDeparture === today && (e.status === "in_house" || e.status === "checked_out"),
    )
    .map((e) => toRow(e, e.status === "checked_out"));
  const inHouse = entries.filter((e) => e.status === "in_house").map((e) => toRow(e, false));

  const arrivingByRoom = new Map(
    arrivals.filter((a) => a.roomId && !a.done).map((a) => [a.roomId!, a]),
  );
  const rooms: DayRoom[] = view.roomTypes.flatMap((type) =>
    type.rooms.map((room) => ({
      id: room.id,
      code: room.code,
      state: stateOf(room.id),
      reservationId:
        occupiedRooms.get(room.id) ?? arrivingByRoom.get(room.id)?.reservationId ?? null,
      arrivingGuest: arrivingByRoom.get(room.id)?.guestName ?? null,
    })),
  );
  const toClean = rooms
    .filter((r) => r.state === "dirty")
    .sort((a, b) => Number(!!b.arrivingGuest) - Number(!!a.arrivingGuest));

  const occupiedTonight = entries.filter(
    (e) =>
      e.arrival <= today &&
      today < e.departure &&
      (e.status === "pending" || e.status === "confirmed" || e.status === "in_house"),
  ).length;

  return {
    arrivals,
    departures,
    inHouse,
    rooms,
    toClean,
    occupiedTonight,
    totalRooms: rooms.length,
  };
}

/** Plain-language summary: calculated from the data above, never by a model. */
export function daySummary(day: Day, owed: string | null): string {
  const waiting = day.toClean.filter((r) => r.arrivingGuest);
  const parts: string[] = [];
  const pendingArrivals = day.arrivals.filter((a) => !a.done).length;
  const pendingDepartures = day.departures.filter((d) => !d.done).length;
  if (pendingArrivals === 0 && pendingDepartures === 0) {
    parts.push("No quedan entradas ni salidas por registrar hoy.");
  } else if (waiting.length === 0) {
    parts.push("Las habitaciones sucias no reciben huéspedes hoy.");
  }
  if (waiting.length > 0) {
    parts.push(
      `${waiting.length === 1 ? "Falta 1 habitación" : `Faltan ${waiting.length} habitaciones`} por limpiar para las llegadas de hoy. Empiece por ${waiting[0]!.code}.`,
    );
  }
  if (owed) parts.push(`Hay ${owed} por cobrar.`);
  return parts.join(" ");
}

const MONTHS = ["ene", "feb", "mar", "abr", "may", "jun", "jul", "ago", "sep", "oct", "nov", "dic"];

export function formatStayRange(arrival: LocalDate, departure: LocalDate): string {
  const part = (d: LocalDate) => ({
    day: Number(d.slice(8)),
    month: MONTHS[Number(d.slice(5, 7)) - 1],
  });
  const a = part(arrival);
  const b = part(departure);
  return a.month === b.month
    ? `${a.day} → ${b.day} ${b.month}`
    : `${a.day} ${a.month} → ${b.day} ${b.month}`;
}
