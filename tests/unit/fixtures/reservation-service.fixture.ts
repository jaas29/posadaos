// TEST FIXTURE ONLY — not a reservation backend. It records calls made through the public
// ReservationService seam so UI handlers can be checked; real behavior comes from P02.
import type { LocalDate } from "@/contracts/dates";
import type {
  ReservationDetail,
  ReservationService,
  ReservationWorkspaceOperations,
} from "@/contracts/reservations";
import type { OperationResult } from "@/contracts/result";

export const d = (value: string) => value as LocalDate;

export const FIXTURE_RESERVATION: ReservationDetail = {
  id: "40000000-0000-4000-8000-000000000001",
  code: "R-000001",
  status: "confirmed",
  source: "phone",
  currency: "USD",
  notes: "Llegada tarde",
  revision: 3,
  createdAt: "2026-10-30T15:00:00Z",
  guest: { id: "g1", fullName: "Huésped Ficticio", email: null, phone: null },
  items: [
    {
      id: "50000000-0000-4000-8000-000000000001",
      roomTypeId: "20000000-0000-4000-8000-000000000001",
      roomTypeName: "Habitación Estándar",
      arrival: d("2026-12-01"),
      departure: d("2026-12-05"),
      nights: 4,
      adults: 2,
      children: 0,
      assignedRoom: null,
    },
  ],
};

type Calls = { [K in keyof ReservationWorkspaceOperations | "createReservation"]?: unknown[] };

export function fixtureService(
  overrides: Partial<ReservationService> = {},
  { withWorkspace = true }: { withWorkspace?: boolean } = {},
) {
  const calls: Calls = {};
  const record =
    <T>(name: keyof Calls, result: OperationResult<T>) =>
    async (input: unknown) => {
      (calls[name] ??= []).push(input);
      return result;
    };
  const mutationOk = {
    status: "ok" as const,
    data: { reservationId: FIXTURE_RESERVATION.id, revision: 4, replayed: false },
  };
  const service: ReservationService = {
    createReservation: record("createReservation", {
      status: "ok",
      data: { reservationId: FIXTURE_RESERVATION.id, code: "R-000001", replayed: false },
    }),
    getReservation: async () => ({ status: "ok", data: FIXTURE_RESERVATION }),
    getCalendar: async () => ({
      status: "validation",
      code: "fixture",
      message: "Calendario no incluido en el fixture.",
    }),
    ...(withWorkspace
      ? {
          changeReservation: record("changeReservation", mutationOk),
          cancelReservation: record("cancelReservation", mutationOk),
          assignReservation: record("assignReservation", mutationOk),
          searchReservations: record("searchReservations", {
            status: "ok",
            data: { reservations: [], hasMore: false },
          }),
        }
      : {}),
    ...overrides,
  };
  return { service, calls };
}

export function form(entries: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(entries)) data.append(key, value);
  return data;
}
