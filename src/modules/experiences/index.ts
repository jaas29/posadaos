// Experiences module public interface (P09): per-property catalog of tours/transport,
// bookings for a stay, supplier confirmation states with an audit trail, the guest
// itinerary, and exactly-once folio posting through the finance module's public interface.
//
// Charging: experiences_mutate never writes ledger rows. After a supplier confirmation (or
// an explicit staff action when the item's policy is manual) this service opens/reuses the
// folio and posts the charge with finance.postEntry using the booking-derived key
// `exp-charge:<booking id>` and a payload built only from the booking's confirmation
// snapshot. A double submit, a retry after a timeout or two staff members confirming at
// once therefore replay the same finance request: one ledger entry. The entry is then
// linked with experiences_mutate('record_charge'), which verifies it in the database.
//
// Cancelling never refunds. Reversing a posted charge is reverseCharge, an explicit staff
// action that finance_mutate authorizes with finance.reverse.
import { z } from "zod";
import type { Actor } from "@/contracts/access";
import type { ReservationDetail } from "@/contracts/reservations";
import type { FailedResult, OperationResult } from "@/contracts/result";
import type {
  FinanceMutationResult,
  OpenFolioInput,
  PostEntryInput,
  ReverseEntryInput,
} from "@/modules/finance";
import type { Json } from "@/platform/supabase/database.types";
import type { AppSupabaseClient } from "@/platform/supabase/types";
import { mapExperienceError } from "./errors";
import {
  chargeEntryInput,
  financeKeys,
  type BookingStatus,
  type ChargePolicy,
  type ExperienceKind,
  type PricingUnit,
} from "./rules";
import {
  changeSchema,
  closeSchema,
  confirmSchema,
  invalid,
  itemSchema,
  requestSchema,
  reverseSchema,
  supplierSchema,
  updateItemSchema,
  type ChangeExperienceInput,
  type CloseExperienceInput,
  type ConfirmExperienceInput,
  type ItemInput,
  type RequestExperienceInput,
  type ReverseChargeInput,
  type SupplierInput,
  type UpdateItemInput,
} from "./validation";

export * from "./rules";
export * from "./validation";
export { mapExperienceError } from "./errors";

/** Finance operations this module depends on (the finance module's public interface). */
export interface FinancePort {
  openFolio(input: OpenFolioInput): Promise<OperationResult<FinanceMutationResult>>;
  postEntry(input: PostEntryInput): Promise<OperationResult<FinanceMutationResult>>;
  reverseEntry(input: ReverseEntryInput): Promise<OperationResult<FinanceMutationResult>>;
}

/** Reservation read this module depends on (reservation module public interface). */
export interface ReservationReadPort {
  getReservation(id: string): Promise<OperationResult<ReservationDetail>>;
}

export interface Supplier {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  notes: string | null;
  active: boolean;
}

export interface CatalogItem {
  id: string;
  supplierId: string;
  supplierName: string;
  kind: ExperienceKind;
  name: string;
  description: string | null;
  priceMinor: string;
  currency: string;
  pricingUnit: PricingUnit;
  supplierCostMinor: string | null;
  capacity: number;
  durationMinutes: number | null;
  defaultPickup: string | null;
  pickupNotes: string | null;
  chargePolicy: ChargePolicy;
  active: boolean;
  revision: number;
}

export interface ExperienceBooking {
  id: string;
  reservationId: string;
  reservationCode: string | null;
  guestId: string | null;
  guestName: string | null;
  itemId: string;
  status: BookingStatus;
  serviceDate: string;
  startTime: string;
  pax: number;
  pickupLocation: string | null;
  pickupTime: string | null;
  flightNumber: string | null;
  notes: string | null;
  kind: ExperienceKind;
  itemName: string;
  supplierId: string;
  supplierName: string;
  pricingUnit: PricingUnit;
  unitPriceMinor: string;
  totalMinor: string;
  supplierCostTotalMinor: string | null;
  currency: string;
  chargePolicy: ChargePolicy;
  supplierReference: string | null;
  chargeFolioId: string | null;
  chargeEntryId: string | null;
  reversalEntryId: string | null;
  revision: number;
  createdAt: string;
}

export interface BookingEvent {
  action:
    | "requested"
    | "changed"
    | "confirmed"
    | "declined"
    | "cancelled"
    | "charge_posted"
    | "charge_reversed";
  fromStatus: BookingStatus | null;
  toStatus: BookingStatus;
  reason: string | null;
  supplierReference: string | null;
  actorId: string;
  actorName: string;
  occurredAt: string;
}

export interface BookingMutationResult {
  bookingId: string;
  status: BookingStatus;
  revision: number;
  replayed: boolean;
}

/** What happened to the folio when a booking was confirmed. */
export type ChargeOutcome =
  | { state: "posted"; entryId: string; folioId: string; replayed: boolean }
  | { state: "manual_policy" }
  | { state: "failed"; result: FailedResult };

export interface ConfirmResult extends BookingMutationResult {
  charge: ChargeOutcome;
}

export interface Itinerary {
  reservation: ReservationDetail;
  bookings: ExperienceBooking[];
}

const MINOR = z.union([z.string(), z.number()]).transform((v) => String(v));
const status = z.enum(["requested", "confirmed", "declined", "cancelled"]);

const supplierRow = z.object({
  id: z.string(),
  name: z.string(),
  phone: z.string().nullable(),
  email: z.string().nullable(),
  notes: z.string().nullable(),
  active: z.boolean(),
});
const itemRow = z.object({
  id: z.string(),
  supplier_id: z.string(),
  kind: z.enum(["tour", "transport"]),
  name: z.string(),
  description: z.string().nullable(),
  price_minor: MINOR,
  currency: z.string(),
  pricing_unit: z.enum(["per_person", "per_booking"]),
  supplier_cost_minor: MINOR.nullable(),
  capacity: z.number(),
  duration_minutes: z.number().nullable(),
  default_pickup: z.string().nullable(),
  pickup_notes: z.string().nullable(),
  charge_policy: z.enum(["on_confirmation", "manual"]),
  active: z.boolean(),
  revision: z.number(),
  experience_suppliers: z.object({ name: z.string() }).nullable(),
});
const ITEM_COLUMNS =
  "id, supplier_id, kind, name, description, price_minor::text, currency, pricing_unit, supplier_cost_minor::text, capacity, duration_minutes, default_pickup, pickup_notes, charge_policy, active, revision, experience_suppliers!experience_items_supplier_id_property_id_fkey(name)";

const bookingRow = z.object({
  id: z.string(),
  reservation_id: z.string(),
  guest_id: z.string().nullable(),
  item_id: z.string(),
  status,
  service_date: z.string(),
  start_time: z.string(),
  pax: z.number(),
  pickup_location: z.string().nullable(),
  pickup_time: z.string().nullable(),
  flight_number: z.string().nullable(),
  notes: z.string().nullable(),
  kind: z.enum(["tour", "transport"]),
  item_name: z.string(),
  supplier_id: z.string(),
  supplier_name: z.string(),
  pricing_unit: z.enum(["per_person", "per_booking"]),
  unit_price_minor: MINOR,
  total_minor: MINOR,
  supplier_cost_total_minor: MINOR.nullable(),
  currency: z.string(),
  charge_policy: z.enum(["on_confirmation", "manual"]),
  supplier_reference: z.string().nullable(),
  charge_folio_id: z.string().nullable(),
  charge_entry_id: z.string().nullable(),
  reversal_entry_id: z.string().nullable(),
  revision: z.number(),
  created_at: z.string(),
  reservations: z.object({ code: z.string() }).nullable().optional(),
  guests: z.object({ full_name: z.string() }).nullable().optional(),
});
const BOOKING_COLUMNS =
  "id, reservation_id, guest_id, item_id, status, service_date, start_time, pax, pickup_location, pickup_time, flight_number, notes, kind, item_name, supplier_id, supplier_name, pricing_unit, unit_price_minor::text, total_minor::text, supplier_cost_total_minor::text, currency, charge_policy, supplier_reference, charge_folio_id, charge_entry_id, reversal_entry_id, revision, created_at, reservations!experience_bookings_reservation_id_property_id_fkey(code), guests!experience_bookings_guest_id_property_id_fkey(full_name)";

function toBooking(r: z.infer<typeof bookingRow>): ExperienceBooking {
  return {
    id: r.id,
    reservationId: r.reservation_id,
    reservationCode: r.reservations?.code ?? null,
    guestId: r.guest_id,
    guestName: r.guests?.full_name ?? null,
    itemId: r.item_id,
    status: r.status,
    serviceDate: r.service_date,
    startTime: r.start_time.slice(0, 5),
    pax: r.pax,
    pickupLocation: r.pickup_location,
    pickupTime: r.pickup_time ? r.pickup_time.slice(0, 5) : null,
    flightNumber: r.flight_number,
    notes: r.notes,
    kind: r.kind,
    itemName: r.item_name,
    supplierId: r.supplier_id,
    supplierName: r.supplier_name,
    pricingUnit: r.pricing_unit,
    unitPriceMinor: r.unit_price_minor,
    totalMinor: r.total_minor,
    supplierCostTotalMinor: r.supplier_cost_total_minor,
    currency: r.currency,
    chargePolicy: r.charge_policy,
    supplierReference: r.supplier_reference,
    chargeFolioId: r.charge_folio_id,
    chargeEntryId: r.charge_entry_id,
    reversalEntryId: r.reversal_entry_id,
    revision: r.revision,
    createdAt: r.created_at,
  };
}

const mutationResult = z.object({
  booking_id: z.string(),
  status,
  revision: z.number(),
  replayed: z.boolean(),
});

function unexpected(): FailedResult {
  const correlationId = crypto.randomUUID();
  console.error("[experiences] unexpected response", { correlationId });
  return {
    status: "retryable_failure",
    code: "unexpected_response",
    message: `Respuesta inesperada del servidor. Intente de nuevo (referencia ${correlationId.slice(0, 8)}).`,
    correlationId,
  };
}

const bookingNotFound: FailedResult = {
  status: "not_found",
  code: "booking_not_found",
  message: "La solicitud de experiencia no existe en este hotel.",
};

export function createExperienceService(
  client: AppSupabaseClient,
  actor: Actor,
  deps: { finance: FinancePort; reservations: ReservationReadPort },
) {
  const db = client;
  const propertyId = actor.property.id;

  async function listSuppliers(): Promise<OperationResult<Supplier[]>> {
    const { data, error } = await db
      .from("experience_suppliers")
      .select("id, name, phone, email, notes, active")
      .eq("property_id", propertyId)
      .order("name");
    if (error) return mapExperienceError(error);
    const rows = z.array(supplierRow).safeParse(data);
    if (!rows.success) return unexpected();
    return { status: "ok", data: rows.data };
  }

  async function listCatalog(
    filter: { activeOnly?: boolean } = {},
  ): Promise<OperationResult<CatalogItem[]>> {
    let query = db.from("experience_items").select(ITEM_COLUMNS).eq("property_id", propertyId);
    if (filter.activeOnly) query = query.eq("active", true);
    const { data, error } = await query.order("kind").order("name");
    if (error) return mapExperienceError(error);
    const rows = z.array(itemRow).safeParse(data);
    if (!rows.success) return unexpected();
    return {
      status: "ok",
      data: rows.data.map((r) => ({
        id: r.id,
        supplierId: r.supplier_id,
        supplierName: r.experience_suppliers?.name ?? "",
        kind: r.kind,
        name: r.name,
        description: r.description,
        priceMinor: r.price_minor,
        currency: r.currency,
        pricingUnit: r.pricing_unit,
        supplierCostMinor: r.supplier_cost_minor,
        capacity: r.capacity,
        durationMinutes: r.duration_minutes,
        defaultPickup: r.default_pickup,
        pickupNotes: r.pickup_notes,
        chargePolicy: r.charge_policy,
        active: r.active,
        revision: r.revision,
      })),
    };
  }

  async function listBookings(
    filter: { from?: string; to?: string; status?: BookingStatus[]; reservationId?: string } = {},
  ): Promise<OperationResult<ExperienceBooking[]>> {
    let query = db
      .from("experience_bookings")
      .select(BOOKING_COLUMNS)
      .eq("property_id", propertyId);
    if (filter.from) query = query.gte("service_date", filter.from);
    if (filter.to) query = query.lt("service_date", filter.to);
    if (filter.status?.length) query = query.in("status", filter.status);
    if (filter.reservationId) query = query.eq("reservation_id", filter.reservationId);
    const { data, error } = await query
      .order("service_date")
      .order("start_time")
      .order("created_at")
      .limit(500);
    if (error) return mapExperienceError(error);
    const rows = z.array(bookingRow).safeParse(data);
    if (!rows.success) return unexpected();
    return { status: "ok", data: rows.data.map(toBooking) };
  }

  async function loadBooking(bookingId: string): Promise<OperationResult<ExperienceBooking>> {
    if (!z.uuid().safeParse(bookingId).success) return bookingNotFound;
    const { data, error } = await db
      .from("experience_bookings")
      .select(BOOKING_COLUMNS)
      .eq("id", bookingId)
      .eq("property_id", propertyId)
      .maybeSingle();
    if (error) return mapExperienceError(error);
    if (!data) return bookingNotFound;
    const row = bookingRow.safeParse(data);
    if (!row.success) return unexpected();
    return { status: "ok", data: toBooking(row.data) };
  }

  async function getBooking(
    bookingId: string,
  ): Promise<OperationResult<ExperienceBooking & { events: BookingEvent[] }>> {
    const booking = await loadBooking(bookingId);
    if (booking.status !== "ok") return booking;
    const [events, staff] = await Promise.all([
      db
        .from("experience_booking_events")
        .select(
          "id, action, from_status, to_status, reason, supplier_reference, actor_id, occurred_at",
        )
        .eq("booking_id", bookingId)
        .eq("property_id", propertyId)
        .order("id"),
      db.from("memberships").select("user_id, display_name").eq("property_id", propertyId),
    ]);
    if (events.error) return mapExperienceError(events.error);
    const names = new Map((staff.data ?? []).map((m) => [m.user_id, m.display_name]));
    const rows = z
      .array(
        z.object({
          action: z.enum([
            "requested",
            "changed",
            "confirmed",
            "declined",
            "cancelled",
            "charge_posted",
            "charge_reversed",
          ]),
          from_status: status.nullable(),
          to_status: status,
          reason: z.string().nullable(),
          supplier_reference: z.string().nullable(),
          actor_id: z.string(),
          occurred_at: z.string(),
        }),
      )
      .safeParse(events.data);
    if (!rows.success) return unexpected();
    return {
      status: "ok",
      data: {
        ...booking.data,
        events: rows.data.map((e) => ({
          action: e.action,
          fromStatus: e.from_status,
          toStatus: e.to_status,
          reason: e.reason,
          supplierReference: e.supplier_reference,
          actorId: e.actor_id,
          actorName: names.get(e.actor_id) ?? `Usuario ${e.actor_id.slice(0, 8)}`,
          occurredAt: e.occurred_at,
        })),
      },
    };
  }

  async function getItinerary(reservationId: string): Promise<OperationResult<Itinerary>> {
    const reservation = await deps.reservations.getReservation(reservationId);
    if (reservation.status !== "ok") return reservation;
    const bookings = await listBookings({ reservationId });
    if (bookings.status !== "ok") return bookings;
    return { status: "ok", data: { reservation: reservation.data, bookings: bookings.data } };
  }

  async function mutate(
    action: string,
    key: string,
    payload: Record<string, Json | undefined>,
  ): Promise<OperationResult<BookingMutationResult>> {
    const clean = Object.fromEntries(
      Object.entries(payload).filter(([, v]) => v !== undefined),
    ) as Record<string, Json>;
    const { data, error } = await db.rpc("experiences_mutate", {
      p_property_id: propertyId,
      p_action: action,
      p_idempotency_key: key,
      p_payload: clean,
    });
    if (error) return mapExperienceError(error);
    const parsed = mutationResult.safeParse(data);
    if (!parsed.success) return unexpected();
    return {
      status: "ok",
      data: {
        bookingId: parsed.data.booking_id,
        status: parsed.data.status,
        revision: parsed.data.revision,
        replayed: parsed.data.replayed,
      },
    };
  }

  const schedulePayload = (v: {
    guestId?: string;
    serviceDate: string;
    startTime: string;
    pax: number;
    pickupLocation?: string;
    pickupTime?: string;
    flightNumber?: string;
    notes?: string;
  }) => ({
    guest_id: v.guestId,
    service_date: v.serviceDate,
    start_time: v.startTime,
    pax: v.pax,
    pickup_location: v.pickupLocation,
    pickup_time: v.pickupTime,
    flight_number: v.flightNumber,
    notes: v.notes,
  });

  async function request(input: RequestExperienceInput) {
    const parsed = requestSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const v = parsed.data;
    return mutate("request", v.idempotencyKey, {
      reservation_id: v.reservationId,
      item_id: v.itemId,
      ...schedulePayload(v),
    });
  }

  async function change(input: ChangeExperienceInput) {
    const parsed = changeSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const v = parsed.data;
    return mutate("change", v.idempotencyKey, {
      booking_id: v.bookingId,
      expected_revision: v.expectedRevision,
      ...schedulePayload(v),
    });
  }

  /**
   * Posts the booking's charge to its folio exactly once. Safe to call repeatedly: an
   * already-linked charge is returned, and an unlinked one is re-requested with the same
   * finance idempotency key and payload, so the ledger replays instead of posting again.
   */
  async function postCharge(
    bookingId: string,
  ): Promise<OperationResult<{ entryId: string; folioId: string; replayed: boolean }>> {
    const loaded = await loadBooking(bookingId);
    if (loaded.status !== "ok") return loaded;
    const b = loaded.data;
    if (b.chargeEntryId && b.chargeFolioId) {
      return {
        status: "ok",
        data: { entryId: b.chargeEntryId, folioId: b.chargeFolioId, replayed: true },
      };
    }
    if (b.status !== "confirmed") {
      return {
        status: "validation",
        code: "charge_requires_confirmation",
        message: "Solo una experiencia confirmada por el proveedor se carga al folio.",
      };
    }
    const folio = await deps.finance.openFolio({
      idempotencyKey: financeKeys.folio(b.reservationId, b.currency),
      reservationId: b.reservationId,
      currency: b.currency,
    });
    if (folio.status !== "ok") return folio;
    const posted = await deps.finance.postEntry(chargeEntryInput(b, folio.data.folioId));
    if (posted.status !== "ok") return posted;
    if (!posted.data.entryId) return unexpected();
    const linked = await mutate("record_charge", financeKeys.link(b.id), {
      booking_id: b.id,
      folio_id: posted.data.folioId,
      entry_id: posted.data.entryId,
    });
    if (linked.status !== "ok") return linked;
    return {
      status: "ok",
      data: {
        entryId: posted.data.entryId,
        folioId: posted.data.folioId,
        replayed: posted.data.replayed,
      },
    };
  }

  /** Supplier confirmed (recorded manually by staff); posts the charge per item policy. */
  async function confirm(input: ConfirmExperienceInput): Promise<OperationResult<ConfirmResult>> {
    const parsed = confirmSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const v = parsed.data;
    const confirmed = await mutate("confirm", v.idempotencyKey, {
      booking_id: v.bookingId,
      expected_revision: v.expectedRevision,
      supplier_reference: v.supplierReference,
    });
    if (confirmed.status !== "ok") return confirmed;
    const booking = await loadBooking(v.bookingId);
    if (booking.status !== "ok") {
      return {
        status: "ok",
        data: { ...confirmed.data, charge: { state: "failed", result: booking } },
      };
    }
    if (booking.data.chargePolicy === "manual" && !booking.data.chargeEntryId) {
      return { status: "ok", data: { ...confirmed.data, charge: { state: "manual_policy" } } };
    }
    const charge = await postCharge(v.bookingId);
    return {
      status: "ok",
      data: {
        ...confirmed.data,
        charge:
          charge.status === "ok"
            ? { state: "posted", ...charge.data }
            : { state: "failed", result: charge },
      },
    };
  }

  async function close(action: "decline" | "cancel", input: CloseExperienceInput) {
    const parsed = closeSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const v = parsed.data;
    return mutate(action, v.idempotencyKey, {
      booking_id: v.bookingId,
      expected_revision: v.expectedRevision,
      reason: v.reason,
    });
  }

  /** Supplier declined a pending request. No charge exists for a pending request. */
  const decline = (input: CloseExperienceInput) => close("decline", input);
  /** Cancels the booking only. A posted charge stays on the folio until reverseCharge. */
  const cancel = (input: CloseExperienceInput) => close("cancel", input);

  /**
   * Explicit staff reversal of a cancelled booking's posted charge, through the finance
   * module (finance.reverse permission, enforced by finance_mutate).
   */
  async function reverseCharge(
    input: ReverseChargeInput,
  ): Promise<OperationResult<{ reversalEntryId: string; replayed: boolean }>> {
    const parsed = reverseSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const v = parsed.data;
    const loaded = await loadBooking(v.bookingId);
    if (loaded.status !== "ok") return loaded;
    const b = loaded.data;
    if (!b.chargeEntryId || !b.chargeFolioId) {
      return {
        status: "validation",
        code: "no_charge",
        message: "Esta experiencia no tiene un cargo en el folio.",
      };
    }
    if (b.reversalEntryId) {
      return { status: "ok", data: { reversalEntryId: b.reversalEntryId, replayed: true } };
    }
    if (b.status !== "cancelled") {
      return {
        status: "validation",
        code: "reverse_requires_cancellation",
        message: "Cancele la experiencia antes de revertir su cargo.",
      };
    }
    const reversed = await deps.finance.reverseEntry({
      idempotencyKey: financeKeys.reverse(b.id, v.idempotencyKey),
      folioId: b.chargeFolioId,
      entryId: b.chargeEntryId,
      reason: v.reason,
    });
    if (reversed.status !== "ok") return reversed;
    if (!reversed.data.entryId) return unexpected();
    const linked = await mutate("record_reversal", financeKeys.unlink(reversed.data.entryId), {
      booking_id: b.id,
      entry_id: reversed.data.entryId,
    });
    if (linked.status !== "ok") return linked;
    return {
      status: "ok",
      data: { reversalEntryId: reversed.data.entryId, replayed: reversed.data.replayed },
    };
  }

  async function configure(
    action: "create_supplier" | "create_item" | "update_item",
    key: string,
    payload: Record<string, Json | undefined>,
  ): Promise<OperationResult<{ id: string; replayed: boolean }>> {
    const clean = Object.fromEntries(
      Object.entries(payload).filter(([, v]) => v !== undefined),
    ) as Record<string, Json>;
    const { data, error } = await db.rpc("experiences_configure", {
      p_property_id: propertyId,
      p_action: action,
      p_idempotency_key: key,
      p_payload: clean,
    });
    if (error) return mapExperienceError(error);
    const parsed = z
      .object({
        supplier_id: z.string().optional(),
        item_id: z.string().optional(),
        replayed: z.boolean(),
      })
      .safeParse(data);
    const id = parsed.success ? (parsed.data.supplier_id ?? parsed.data.item_id) : undefined;
    if (!parsed.success || !id) return unexpected();
    return { status: "ok", data: { id, replayed: parsed.data.replayed } };
  }

  async function createSupplier(input: SupplierInput) {
    const parsed = supplierSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const v = parsed.data;
    return configure("create_supplier", v.idempotencyKey, {
      name: v.name,
      phone: v.phone,
      email: v.email,
      notes: v.notes,
    });
  }

  const itemPayload = (v: z.output<typeof itemSchema>) => ({
    supplier_id: v.supplierId,
    kind: v.kind,
    name: v.name,
    description: v.description,
    price_minor: v.priceMinor,
    currency: v.currency,
    pricing_unit: v.pricingUnit,
    supplier_cost_minor: v.supplierCostMinor,
    capacity: v.capacity,
    duration_minutes: v.durationMinutes,
    default_pickup: v.defaultPickup,
    pickup_notes: v.pickupNotes,
    charge_policy: v.chargePolicy,
  });

  async function createItem(input: ItemInput) {
    const parsed = itemSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    return configure("create_item", parsed.data.idempotencyKey, itemPayload(parsed.data));
  }

  async function updateItem(input: UpdateItemInput) {
    const parsed = updateItemSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const v = parsed.data;
    return configure("update_item", v.idempotencyKey, {
      ...itemPayload(v),
      item_id: v.itemId,
      expected_revision: v.expectedRevision,
      active: v.active,
    });
  }

  return {
    listSuppliers,
    listCatalog,
    listBookings,
    getBooking,
    getItinerary,
    request,
    change,
    confirm,
    decline,
    cancel,
    postCharge,
    reverseCharge,
    createSupplier,
    createItem,
    updateItem,
  };
}

export type ExperienceService = ReturnType<typeof createExperienceService>;
