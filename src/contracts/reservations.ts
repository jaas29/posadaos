// Frozen P01 reservation interface. P02 extends the implementation (change, cancel,
// assign, transition, quote); P03 builds UI against ReservationService, and a labeled
// fixture implementation may satisfy it until the real one is integrated.
import { z } from "zod";
import { isLocalDate, type LocalDate } from "./dates";
import type { OperationResult } from "./result";

export const RESERVATION_STATUSES = [
  "pending",
  "confirmed",
  "in_house",
  "checked_out",
  "cancelled",
  "no_show",
] as const;
export type ReservationStatus = (typeof RESERVATION_STATUSES)[number];

export const RESERVATION_SOURCES = [
  "direct",
  "direct_web",
  "phone",
  "email",
  "walk_in",
  "booking_com",
  "expedia",
  "import",
  "other",
] as const;
export type ReservationSource = (typeof RESERVATION_SOURCES)[number];

export const STATUS_LABELS: Record<ReservationStatus, string> = {
  pending: "Pendiente",
  confirmed: "Confirmada",
  in_house: "En casa",
  checked_out: "Salida registrada",
  cancelled: "Cancelada",
  no_show: "No se presentó",
};

export const SOURCE_LABELS: Record<ReservationSource, string> = {
  direct: "Directa",
  direct_web: "Directa (web)",
  phone: "Teléfono",
  email: "Correo",
  walk_in: "Sin reserva previa",
  booking_com: "Booking.com",
  expedia: "Expedia",
  import: "Importación",
  other: "Otra",
};

const localDate = z
  .string()
  .refine(isLocalDate, { message: "Ingrese una fecha válida (AAAA-MM-DD)." })
  .transform((value) => value as LocalDate);

const optionalText = (max: number, message: string) =>
  z
    .string()
    .trim()
    .max(max, { message })
    .transform((value) => (value === "" ? undefined : value))
    .optional();

export const stayItemInputSchema = z
  .object({
    roomTypeId: z.uuid({ message: "Seleccione un tipo de habitación." }),
    roomId: z
      .union([z.uuid({ message: "Habitación inválida." }), z.literal("")])
      .optional()
      .transform((value) => (value ? value : undefined)),
    ratePlanId: z
      .union([z.uuid({ message: "Seleccione un plan de tarifas válido." }), z.literal("")])
      .optional()
      .transform((value) => (value ? value : undefined)),
    acceptedTotalMinor: z
      .union([
        z.string().regex(/^\d{1,19}$/, "La cotización aceptada no es válida."),
        z.literal(""),
      ])
      .optional()
      .transform((value) => (value ? value : undefined)),
    acceptedRatePlanRevision: z
      .union([z.coerce.number().int().min(1), z.literal("")])
      .optional()
      .transform((value) => (value === "" ? undefined : value)),
    acceptedPriceAcknowledged: z
      .union([z.literal("si"), z.literal(""), z.boolean()])
      .optional()
      .transform((value) => value === "si" || value === true),
    arrival: localDate,
    departure: localDate,
    adults: z.coerce
      .number({ message: "Indique el número de adultos." })
      .int()
      .min(1, { message: "Debe haber al menos un adulto." })
      .max(20),
    children: z.coerce.number().int().min(0, { message: "Número de niños inválido." }).max(20),
  })
  .superRefine((item, context) => {
    const hasAcceptance = Boolean(
      item.ratePlanId ||
      item.acceptedTotalMinor ||
      item.acceptedRatePlanRevision ||
      item.acceptedPriceAcknowledged,
    );
    if (
      hasAcceptance &&
      (!item.ratePlanId || !item.acceptedTotalMinor || !item.acceptedRatePlanRevision)
    ) {
      context.addIssue({
        code: "custom",
        path: ["ratePlanId"],
        message: "Vuelva a cotizar y aceptar el total antes de guardar.",
      });
    }
    if (item.ratePlanId && !item.acceptedPriceAcknowledged) {
      context.addIssue({
        code: "custom",
        path: ["acceptedPriceAcknowledged"],
        message: "Confirme que acepta el total cotizado.",
      });
    }
  })
  .refine((item) => item.departure > item.arrival, {
    message: "La salida debe ser posterior a la llegada.",
    path: ["departure"],
  });

export const createReservationInputSchema = z.object({
  idempotencyKey: z.string().min(8).max(200),
  source: z.enum(RESERVATION_SOURCES).default("direct"),
  notes: optionalText(4000, "Las notas no pueden superar 4000 caracteres."),
  guest: z.object({
    fullName: z
      .string()
      .trim()
      .min(1, { message: "Ingrese el nombre del huésped." })
      .max(200, { message: "El nombre es demasiado largo." }),
    email: z
      .union([z.email({ message: "Correo electrónico inválido." }), z.literal("")])
      .optional()
      .transform((value) => (value ? value : undefined)),
    phone: optionalText(40, "El teléfono es demasiado largo."),
  }),
  items: z
    .array(stayItemInputSchema)
    .min(1, { message: "Agregue al menos una habitación." })
    .max(10, { message: "Máximo 10 habitaciones por reserva." }),
});

export type CreateReservationInput = z.input<typeof createReservationInputSchema>;
export type ValidCreateReservationInput = z.output<typeof createReservationInputSchema>;

export interface CreateReservationResult {
  reservationId: string;
  code: string;
  /** True when the idempotency key matched an existing identical submission. */
  replayed: boolean;
}

export interface StayItemDetail {
  id: string;
  roomTypeId: string;
  roomTypeName: string;
  arrival: LocalDate;
  departure: LocalDate;
  nights: number;
  adults: number;
  children: number;
  assignedRoom: { id: string; code: string; name: string } | null;
  /** Full current allocation, including unassigned gaps, once P02 is integrated. */
  assignments?: RoomAssignmentSegment[];
}

export interface RoomAssignmentSegment {
  roomId: string | null;
  arrival: LocalDate;
  departure: LocalDate;
}

export interface ReservationMutationInput {
  reservationId: string;
  expectedRevision: number;
  idempotencyKey: string;
  reason: string;
}

export interface ChangeReservationInput extends ReservationMutationInput {
  /** Full replacement set. Existing items retain their IDs; new items omit id. */
  // An unchanged retained item's dates/type with no roomId keeps its complete
  // allocation. Changed dates/type require reassignment; use assignReservation
  // to explicitly clear or replace room segments.
  items: (CreateReservationInput["items"][number] & { id?: string })[];
  notes?: string;
}

export interface AssignReservationInput extends ReservationMutationInput {
  stayItemId: string;
  /** Ordered non-overlapping segments partition the entire stay, including null rooms. */
  segments: RoomAssignmentSegment[];
}

export interface ReservationMutationResult {
  reservationId: string;
  revision: number;
  replayed: boolean;
}

export interface ReservationSearchInput {
  query: string;
  status?: ReservationStatus;
  from?: LocalDate;
  to?: LocalDate;
  limit?: number;
}

export interface ReservationSearchResult {
  reservations: ReservationDetail[];
  hasMore: boolean;
}

/** Frozen P02/P03 seam. P02 owns implementation; P03 owns ordinary staff forms. */
export interface ReservationWorkspaceOperations {
  changeReservation(
    input: ChangeReservationInput,
  ): Promise<OperationResult<ReservationMutationResult>>;
  cancelReservation(
    input: ReservationMutationInput,
  ): Promise<OperationResult<ReservationMutationResult>>;
  assignReservation(
    input: AssignReservationInput,
  ): Promise<OperationResult<ReservationMutationResult>>;
  searchReservations(
    input: ReservationSearchInput,
  ): Promise<OperationResult<ReservationSearchResult>>;
}

export interface ReservationDetail {
  id: string;
  code: string;
  status: ReservationStatus;
  source: ReservationSource;
  currency: string;
  notes: string | null;
  revision: number;
  createdAt: string;
  guest: { id: string; fullName: string; email: string | null; phone: string | null };
  items: StayItemDetail[];
}

export interface CalendarRange {
  from: LocalDate;
  /** Exclusive end date. */
  to: LocalDate;
}

/** Active physical-room blocks visible through the reservation module. */
export interface InventoryBlockSummary {
  id: string;
  roomId: string;
  roomCode: string;
  arrival: LocalDate;
  departure: LocalDate;
  reason: string;
}

export interface InventoryBlockReadOperations {
  /** Returns active blocks overlapping the property-local half-open date range. */
  listInventoryBlocks(
    input: CalendarRange & { roomId?: string },
  ): Promise<OperationResult<InventoryBlockSummary[]>>;
}

export interface CalendarEntry {
  stayItemId: string;
  reservationId: string;
  code: string;
  status: ReservationStatus;
  guestName: string;
  roomTypeId: string;
  /** Assigned room for this segment; null for an unassigned (type-only) booking. */
  roomId: string | null;
  /** Segment dates: equal to the stay dates unless the stay has room-move segments. */
  arrival: LocalDate;
  departure: LocalDate;
  stayArrival: LocalDate;
  stayDeparture: LocalDate;
  adults: number;
  children: number;
  /** Set for a read-only copy from another system; `reservationId` is then that system's id. */
  externalSource?: "cloudbeds";
  /** The room as the other system names it, when it matches no room here. */
  externalRoomLabel?: string;
}

export interface CalendarRoomType {
  id: string;
  code: string;
  name: string;
  maxOccupancy: number;
  rooms: { id: string; code: string; name: string }[];
  /** Sellable units left per local night in the range (type-level inventory). */
  availability: Record<LocalDate, number>;
}

export interface CalendarView {
  range: CalendarRange;
  nights: LocalDate[];
  roomTypes: CalendarRoomType[];
  entries: CalendarEntry[];
}

// Optional only during the first parallel wave: P03 must show unavailable outcomes
// when a capability is absent. After P02 integration all workspace methods are required.
export interface ReservationService extends Partial<ReservationWorkspaceOperations> {
  createReservation(
    input: CreateReservationInput,
  ): Promise<OperationResult<CreateReservationResult>>;
  getReservation(reservationId: string): Promise<OperationResult<ReservationDetail>>;
  getCalendar(range: CalendarRange): Promise<OperationResult<CalendarView>>;
}
