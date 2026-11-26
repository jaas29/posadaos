// Reservation list rows, from search results or (when search is unavailable) from the
// calendar interface's active entries in a date range.
import type { LocalDate } from "@/contracts/dates";
import type {
  CalendarView,
  ReservationDetail,
  ReservationStatus,
  RoomAssignmentSegment,
} from "@/contracts/reservations";
import { currentSegments } from "./segments";

export interface ListedItem {
  id: string;
  roomTypeName: string;
  arrival: LocalDate;
  departure: LocalDate;
  segments: RoomAssignmentSegment[];
}

export interface ListedReservation {
  id: string;
  code: string;
  guestName: string;
  contact: string | null;
  status: ReservationStatus;
  items: ListedItem[];
}

export function fromDetail(r: ReservationDetail): ListedReservation {
  return {
    id: r.id,
    code: r.code,
    guestName: r.guest.fullName,
    contact: [r.guest.email, r.guest.phone].filter(Boolean).join(" · ") || null,
    status: r.status,
    items: r.items.map((item) => ({
      id: item.id,
      roomTypeName: item.roomTypeName,
      arrival: item.arrival,
      departure: item.departure,
      segments: currentSegments(item),
    })),
  };
}

const byDate = (a: { arrival: LocalDate }, b: { arrival: LocalDate }) =>
  a.arrival < b.arrival ? -1 : a.arrival > b.arrival ? 1 : 0;

/** Groups calendar entries (one per assignment segment) back into reservations. */
export function buildRangeListing(
  view: CalendarView,
  status?: ReservationStatus,
): ListedReservation[] {
  const typeNames = new Map(view.roomTypes.map((t) => [t.id, t.name]));
  const reservations = new Map<string, ListedReservation>();
  for (const entry of view.entries) {
    if (status && entry.status !== status) continue;
    let reservation = reservations.get(entry.reservationId);
    if (!reservation) {
      reservation = {
        id: entry.reservationId,
        code: entry.code,
        guestName: entry.guestName,
        contact: null,
        status: entry.status,
        items: [],
      };
      reservations.set(entry.reservationId, reservation);
    }
    let item = reservation.items.find((i) => i.id === entry.stayItemId);
    if (!item) {
      item = {
        id: entry.stayItemId,
        roomTypeName: typeNames.get(entry.roomTypeId) ?? "",
        arrival: entry.stayArrival,
        departure: entry.stayDeparture,
        segments: [],
      };
      reservation.items.push(item);
    }
    item.segments.push({
      roomId: entry.roomId,
      arrival: entry.arrival,
      departure: entry.departure,
    });
  }
  const rows = [...reservations.values()];
  for (const row of rows) {
    row.items.sort(byDate);
    for (const item of row.items) item.segments.sort(byDate);
  }
  return rows.sort((a, b) => byDate(a.items[0]!, b.items[0]!) || (a.code < b.code ? -1 : 1));
}
