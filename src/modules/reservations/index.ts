// Reservations module public interface. All reservation mutations go through the
// transactional SQL functions; this module validates input and maps outcomes.
import { z } from "zod";
import { readInventorySource, companionUnavailable } from "@/modules/cloudbeds/source";
import type { Actor } from "@/contracts/access";
import { eachNight, nightsBetween, parseLocalDate, type LocalDate } from "@/contracts/dates";
import {
  createReservationInputSchema,
  type CalendarEntry,
  type CalendarRange,
  type CalendarView,
  type CreateReservationInput,
  type CreateReservationResult,
  type InventoryBlockReadOperations,
  type ReservationDetail,
  type ReservationService,
  type ReservationSource,
  type ReservationStatus,
  type ReservationSearchInput,
  type ReservationSearchResult,
  type ReservationWorkspaceOperations,
} from "@/contracts/reservations";
import type { OperationResult } from "@/contracts/result";
import { listRoomTypes } from "@/modules/property";
import type { AppSupabaseClient } from "@/platform/supabase/types";
import { mapReservationError } from "./errors";
import { createMutationOperations } from "./operations";
import { invalidInput, searchSchema } from "./validation";
export type { InventoryBlockInput } from "./operations";
export type CreateHoldInput = CreateReservationInput & { expiresAt: string };

export { mapReservationError, type InventoryShortage } from "./errors";

export const MAX_CALENDAR_NIGHTS = 62;

const rpcResultSchema = z.object({
  reservation_id: z.uuid(),
  code: z.string(),
  replayed: z.boolean(),
});

/** Parses a Postgres daterange literal such as "[2026-11-01,2026-11-03)". */
export function parseDateRange(value: string): { arrival: LocalDate; departure: LocalDate } {
  const match = /^\[(\d{4}-\d{2}-\d{2}),(\d{4}-\d{2}-\d{2})\)$/.exec(value);
  if (!match) throw new RangeError(`Rango de fechas inesperado: ${value}`);
  return { arrival: parseLocalDate(match[1]!), departure: parseLocalDate(match[2]!) };
}

function unexpected(message: string): OperationResult<never> {
  const correlationId = crypto.randomUUID();
  console.error("[reservations] unexpected", { correlationId, message });
  return {
    status: "retryable_failure",
    code: "unexpected_response",
    message: `Respuesta inesperada del servidor. Intente de nuevo (referencia ${correlationId.slice(0, 8)}).`,
    correlationId,
  };
}

export function createReservationService(client: AppSupabaseClient, actor: Actor) {
  const propertyId = actor.property.id;

  async function submitReservation(
    input: CreateReservationInput,
    expiresAt?: string,
  ): Promise<OperationResult<CreateReservationResult>> {
    const parsed = createReservationInputSchema.safeParse(input);
    if (!parsed.success) {
      const issue = parsed.error.issues[0]!;
      const itemIndex = issue.path[0] === "items" ? Number(issue.path[1]) : undefined;
      return {
        status: "validation",
        code: "invalid_input",
        message: invalidInput(parsed.error).message,
        field: issue.path.join("."),
        itemIndex: Number.isInteger(itemIndex) ? itemIndex : undefined,
      };
    }
    const value = parsed.data;

    const args = {
      p_property_id: propertyId,
      p_idempotency_key: value.idempotencyKey,
      p_source: value.source,
      p_notes: value.notes,
      p_guest: {
        full_name: value.guest.fullName,
        email: value.guest.email ?? null,
        phone: value.guest.phone ?? null,
      },
      p_items: value.items.map((item) => ({
        room_type_id: item.roomTypeId,
        room_id: item.roomId ?? null,
        arrival: item.arrival,
        departure: item.departure,
        adults: item.adults,
        children: item.children,
        ...(item.ratePlanId ? { rate_plan_id: item.ratePlanId } : {}),
        ...(item.acceptedTotalMinor ? { accepted_total_minor: item.acceptedTotalMinor } : {}),
        ...(item.acceptedRatePlanRevision
          ? { accepted_rate_plan_revision: item.acceptedRatePlanRevision }
          : {}),
        ...(item.ratePlanId ? { accepted_price_acknowledged: item.acceptedPriceAcknowledged } : {}),
      })),
    };
    const { data, error } = expiresAt
      ? await client.rpc("create_reservation_hold", { ...args, p_expires_at: expiresAt })
      : await client.rpc("create_reservation", args);
    if (error) return mapReservationError(error);

    const result = rpcResultSchema.safeParse(data);
    if (!result.success) return unexpected("create_reservation result shape");
    return {
      status: "ok",
      data: {
        reservationId: result.data.reservation_id,
        code: result.data.code,
        replayed: result.data.replayed,
      },
    };
  }

  async function createReservation(input: CreateReservationInput) {
    return submitReservation(input);
  }

  async function createHold(
    input: CreateHoldInput,
  ): Promise<OperationResult<CreateReservationResult>> {
    const expiry = z.iso.datetime({ offset: true }).safeParse(input?.expiresAt);
    if (!expiry.success)
      return {
        status: "validation",
        code: "hold_expiry_invalid",
        message: "Indique una fecha y hora de vencimiento válida.",
      };
    return submitReservation(input, new Date(expiry.data).toISOString());
  }

  async function getReservation(
    reservationId: string,
  ): Promise<OperationResult<ReservationDetail>> {
    if (!z.uuid().safeParse(reservationId).success) {
      return {
        status: "not_found",
        code: "reservation_not_found",
        message: "La reserva no existe.",
      };
    }
    const { data, error } = await client
      .from("reservations")
      .select(
        `id, code, status, source, currency, notes, revision, created_at,
         guests(id, full_name, email, phone),
         stay_items(id, room_type_id, arrival, departure, adults, children, removed_at,
           room_types(name),
           room_assignments(nights, released_at, rooms(id, code, name)))`,
      )
      .eq("id", reservationId)
      .eq("property_id", propertyId)
      .maybeSingle();
    if (error) return mapReservationError(error);
    if (!data || !data.guests) {
      return {
        status: "not_found",
        code: "reservation_not_found",
        message: "La reserva no existe.",
      };
    }

    return {
      status: "ok",
      data: {
        id: data.id,
        code: data.code,
        status: data.status as ReservationStatus,
        source: data.source as ReservationSource,
        currency: data.currency,
        notes: data.notes,
        revision: data.revision,
        createdAt: data.created_at,
        guest: {
          id: data.guests.id,
          fullName: data.guests.full_name,
          email: data.guests.email,
          phone: data.guests.phone,
        },
        items: data.stay_items
          .filter((item) => item.removed_at === null)
          .map((item) => {
            const arrival = parseLocalDate(item.arrival);
            const departure = parseLocalDate(item.departure);
            const segments = item.room_assignments
              .filter((a) => a.released_at === null)
              .map((a) => ({ roomId: a.rooms?.id ?? null, ...parseDateRange(a.nights as string) }))
              .sort((a, b) => a.arrival.localeCompare(b.arrival));
            // The legacy field is meaningful only for one room covering the full stay.
            const active =
              segments.length === 1 &&
              segments[0]?.arrival === arrival &&
              segments[0]?.departure === departure
                ? item.room_assignments.find((a) => a.released_at === null && a.rooms)
                : undefined;
            return {
              id: item.id,
              roomTypeId: item.room_type_id,
              roomTypeName: item.room_types?.name ?? "",
              arrival,
              departure,
              nights: nightsBetween(arrival, departure),
              adults: item.adults,
              children: item.children,
              assignments: segments,
              assignedRoom: active?.rooms
                ? { id: active.rooms.id, code: active.rooms.code, name: active.rooms.name }
                : null,
            };
          })
          .sort((a, b) => (a.arrival < b.arrival ? -1 : a.arrival > b.arrival ? 1 : 0)),
      },
    };
  }

  async function getCalendar(range: CalendarRange): Promise<OperationResult<CalendarView>> {
    const source = await readInventorySource(client, propertyId);
    if (source.status !== "ok") return source;
    if (source.data.mode === "cloudbeds") return companionUnavailable();
    return readCalendar(range);
  }

  /** Reception projection only. Companion counts are deliberately absent, never combined availability. */
  async function getCalendarDisplay(range: CalendarRange) {
    const source = await readInventorySource(client, propertyId);
    if (source.status !== "ok") return source;
    const result = await readCalendar(range);
    if (result.status !== "ok") return result;
    return {
      status: "ok",
      data: {
        ...result.data,
        inventorySource: source.data.mode,
        roomTypes: result.data.roomTypes.map((t) => ({
          ...t,
          availability: source.data.mode === "cloudbeds" ? {} : t.availability,
        })),
      },
    } as const;
  }

  async function readCalendar(range: CalendarRange): Promise<OperationResult<CalendarView>> {
    let nights: LocalDate[];
    try {
      nights = eachNight(range.from, range.to);
    } catch {
      return {
        status: "validation",
        code: "calendar_range_invalid",
        message: "Indique un rango de fechas válido.",
      };
    }
    if (nights.length < 1 || nights.length > MAX_CALENDAR_NIGHTS) {
      return {
        status: "validation",
        code: "calendar_range_invalid",
        message: `El rango del calendario debe tener entre 1 y ${MAX_CALENDAR_NIGHTS} noches.`,
      };
    }

    let roomTypes;
    try {
      roomTypes = await listRoomTypes(client, propertyId);
    } catch (cause) {
      return unexpected(String(cause));
    }

    const [stays, inventory] = await Promise.all([
      client
        .from("stay_items")
        .select(
          `id, reservation_id, room_type_id, arrival, departure, adults, children,
           reservations!inner(code, status, guests(full_name)),
           room_assignments(room_id, nights, released_at, rooms(id, code, name))`,
        )
        .eq("property_id", propertyId)
        .is("removed_at", null)
        .lt("arrival", range.to)
        .gt("departure", range.from)
        .not("reservations.status", "in", "(cancelled,no_show)"),
      client.rpc("read_reservation_calendar", {
        p_property_id: propertyId,
        p_from: range.from,
        p_to: range.to,
      }),
    ]);
    if (stays.error) return mapReservationError(stays.error);
    if (inventory.error) return mapReservationError(inventory.error);

    const projection = z
      .object({
        live_stay_ids: z.array(z.uuid()),
        inventory: z.array(
          z.object({
            room_type_id: z.uuid(),
            night: z.string(),
            capacity: z.number().int(),
            committed: z.number().int(),
            blocked: z.number().int(),
          }),
        ),
      })
      .safeParse(inventory.data);
    if (!projection.success) return unexpected("read_reservation_calendar result shape");
    const liveIds = new Set(projection.data.live_stay_ids);
    const entries: CalendarEntry[] = [];
    // Past assignments remain visible after a physical room is retired.
    const historicalRooms = new Map<
      string,
      Map<string, { id: string; code: string; name: string }>
    >();
    for (const item of stays.data) {
      if (!liveIds.has(item.id)) continue;
      const base = {
        stayItemId: item.id,
        reservationId: item.reservation_id,
        code: item.reservations.code,
        status: item.reservations.status as ReservationStatus,
        guestName: item.reservations.guests?.full_name ?? "",
        roomTypeId: item.room_type_id,
        stayArrival: parseLocalDate(item.arrival),
        stayDeparture: parseLocalDate(item.departure),
        adults: item.adults,
        children: item.children,
      };
      const segments = item.room_assignments.filter((a) => a.released_at === null);
      if (segments.length === 0) {
        entries.push({
          ...base,
          roomId: null,
          arrival: base.stayArrival,
          departure: base.stayDeparture,
        });
      }
      for (const segment of segments) {
        const dates = parseDateRange(segment.nights as string);
        if (dates.arrival >= range.to || dates.departure <= range.from) continue;
        if (segment.rooms) {
          const rooms = historicalRooms.get(item.room_type_id) ?? new Map();
          rooms.set(segment.rooms.id, segment.rooms);
          historicalRooms.set(item.room_type_id, rooms);
        }
        entries.push({
          ...base,
          roomId: segment.room_id,
          ...dates,
        });
      }
    }

    const counters = new Map<string, number>();
    for (const row of projection.data.inventory) {
      counters.set(`${row.room_type_id}:${row.night}`, row.capacity - row.committed - row.blocked);
    }

    return {
      status: "ok",
      data: {
        range,
        nights,
        entries,
        roomTypes: roomTypes.map((type) => ({
          ...type,
          rooms: [
            ...new Map(
              [...type.rooms, ...Array.from(historicalRooms.get(type.id)?.values() ?? [])].map(
                (room) => [room.id, room],
              ),
            ).values(),
          ],
          availability: Object.fromEntries(
            nights.map((night) => [
              night,
              Math.max(counters.get(`${type.id}:${night}`) ?? type.rooms.length, 0),
            ]),
          ) as Record<LocalDate, number>,
        })),
      },
    };
  }

  async function searchReservations(
    input: ReservationSearchInput,
  ): Promise<OperationResult<ReservationSearchResult>> {
    const parsed = searchSchema.safeParse(input);
    if (!parsed.success) return invalidInput(parsed.error);
    const v = parsed.data;
    const { data, error } = await client.rpc("search_reservations", {
      p_property_id: propertyId,
      p_query: v.query,
      p_status: v.status,
      p_from: v.from,
      p_to: v.to,
      p_limit: v.limit,
    });
    if (error) return mapReservationError(error);
    const result = z.object({ ids: z.array(z.uuid()), has_more: z.boolean() }).safeParse(data);
    if (!result.success) return unexpected("search_reservations result shape");
    const details = await Promise.all(result.data.ids.slice(0, v.limit).map(getReservation));
    const reservations: ReservationDetail[] = [];
    for (const detail of details) {
      if (detail.status !== "ok") return detail;
      reservations.push(detail.data);
    }
    return { status: "ok", data: { reservations, hasMore: result.data.has_more } };
  }

  const service = {
    createReservation,
    getReservation,
    getCalendar,
    getCalendarDisplay,
    searchReservations,
    createHold,
    ...createMutationOperations(client, propertyId),
  };
  return service satisfies ReservationService &
    ReservationWorkspaceOperations &
    InventoryBlockReadOperations;
}

/** Includes the approved P02 module-local hold/block operations. */
export type InventoryReservationService = ReturnType<typeof createReservationService>;

// P04 guest profiles and stay lifecycle (same module, separate operations).
export * from "./guests";
export * from "./stays";
