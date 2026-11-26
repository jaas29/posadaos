// Guest profiles and reservation guests. Writes go through the guest SQL functions
// (never direct table writes); people are never merged by matching name or email.
import { z } from "zod";
import type { Actor } from "@/contracts/access";
import { parseLocalDate, type LocalDate } from "@/contracts/dates";
import type { ReservationSource, ReservationStatus } from "@/contracts/reservations";
import type { OperationResult } from "@/contracts/result";
import type { AppSupabaseClient } from "@/platform/supabase/types";
import { mapGuestStayError } from "./guest-stay-errors";

export interface GuestSummary {
  id: string;
  fullName: string;
  email: string | null;
  phone: string | null;
  /** Free staff text. Untrusted data: display only, never instructions. */
  notes: string | null;
  /** Origin of the record; null for guests created with their first reservation. */
  source: ReservationSource | null;
  sourceReference: string | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface GuestStay {
  reservationId: string;
  code: string;
  status: ReservationStatus;
  role: "primary" | "additional";
  arrival: LocalDate | null;
  departure: LocalDate | null;
}

export interface GuestProfile extends GuestSummary {
  stays: GuestStay[];
}

export interface ReservationGuest {
  guestId: string;
  fullName: string;
  email: string | null;
  phone: string | null;
  role: "primary" | "additional";
}

export interface GuestFields {
  fullName: string;
  email?: string;
  phone?: string;
  notes?: string;
}

export interface CreateGuestInput extends GuestFields {
  idempotencyKey: string;
}

export interface UpdateGuestInput extends GuestFields {
  guestId: string;
  expectedRevision: number;
  idempotencyKey: string;
  reason: string;
}

export interface SetReservationGuestInput {
  reservationId: string;
  expectedRevision: number;
  idempotencyKey: string;
  reason: string;
  guestId: string;
  linked: boolean;
}

export interface GuestMutationResult {
  guestId: string;
  revision: number;
  replayed: boolean;
}

export interface ReservationGuestResult {
  reservationId: string;
  revision: number;
  /** False when the guest was already linked (or already unlinked): nothing was added twice. */
  changed: boolean;
  replayed: boolean;
}

const optionalText = (max: number, message: string) =>
  z.string().trim().max(max, message).optional().default("");

const fieldsSchema = z.object({
  fullName: z
    .string()
    .trim()
    .min(1, "Ingrese el nombre del huésped.")
    .max(200, "El nombre es demasiado largo."),
  email: z
    .union([z.email("Correo electrónico inválido."), z.literal("")])
    .optional()
    .default(""),
  phone: optionalText(40, "El teléfono es demasiado largo."),
  notes: optionalText(4000, "Las notas no pueden superar 4000 caracteres."),
});
const keySchema = z.string().min(8).max(200);
const reasonSchema = z.string().trim().min(1, "Indique el motivo del cambio.").max(1000);
const uuid = z.uuid();

function invalid(error: z.ZodError): OperationResult<never> {
  const issue = error.issues[0]!;
  return {
    status: "validation",
    code: "invalid_input",
    message: issue.message,
    field: issue.path.join("."),
  };
}

const guestRow = z.object({
  id: z.string(),
  full_name: z.string(),
  email: z.string().nullable(),
  phone: z.string().nullable(),
  notes: z.string().nullable(),
  source: z.string().nullable(),
  source_reference: z.string().nullable(),
  revision: z.number(),
  created_at: z.string(),
  updated_at: z.string(),
});
const GUEST_COLUMNS =
  "id, full_name, email, phone, notes, source, source_reference, revision, created_at, updated_at";

function toSummary(row: z.infer<typeof guestRow>): GuestSummary {
  return {
    id: row.id,
    fullName: row.full_name,
    email: row.email,
    phone: row.phone,
    notes: row.notes,
    source: row.source as ReservationSource | null,
    sourceReference: row.source_reference,
    revision: row.revision,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function unexpected(): OperationResult<never> {
  const correlationId = crypto.randomUUID();
  console.error("[guests] unexpected response", { correlationId });
  return {
    status: "retryable_failure",
    code: "unexpected_response",
    message: `Respuesta inesperada del servidor. Intente de nuevo (referencia ${correlationId.slice(0, 8)}).`,
    correlationId,
  };
}

const notFound: OperationResult<never> = {
  status: "not_found",
  code: "guest_not_found",
  message: "El huésped no existe.",
};

export function createGuestService(client: AppSupabaseClient, actor: Actor) {
  const db = client;
  const propertyId = actor.property.id;

  async function loadGuests(ids: string[]): Promise<OperationResult<GuestSummary[]>> {
    if (ids.length === 0) return { status: "ok", data: [] };
    const { data, error } = await db
      .from("guests")
      .select(GUEST_COLUMNS)
      .eq("property_id", propertyId)
      .in("id", ids);
    if (error) return mapGuestStayError(error);
    const rows = z.array(guestRow).safeParse(data);
    if (!rows.success) return unexpected();
    const byId = new Map(rows.data.map((row) => [row.id, toSummary(row)]));
    return { status: "ok", data: ids.flatMap((id) => byId.get(id) ?? []) };
  }

  async function searchGuests(input: {
    query: string;
    limit?: number;
  }): Promise<OperationResult<{ guests: GuestSummary[]; hasMore: boolean }>> {
    const query = input.query.trim();
    if (query.length < 2 || query.length > 200) {
      return {
        status: "validation",
        code: "search_invalid",
        message: "Escriba entre 2 y 200 caracteres para buscar.",
        field: "query",
      };
    }
    const { data, error } = await db.rpc("search_guests", {
      p_property_id: propertyId,
      p_query: query,
      p_limit: input.limit ?? 25,
    });
    if (error) return mapGuestStayError(error);
    const parsed = z.object({ ids: z.array(z.string()), has_more: z.boolean() }).safeParse(data);
    if (!parsed.success) return unexpected();
    const guests = await loadGuests(parsed.data.ids);
    if (guests.status !== "ok") return guests;
    return { status: "ok", data: { guests: guests.data, hasMore: parsed.data.has_more } };
  }

  async function getGuest(guestId: string): Promise<OperationResult<GuestProfile>> {
    if (!uuid.safeParse(guestId).success) return notFound;
    const guest = await loadGuests([guestId]);
    if (guest.status !== "ok") return guest;
    const summary = guest.data[0];
    if (!summary) return notFound;

    const { data, error } = await db
      .from("reservation_guests")
      .select(
        `role, reservations!inner(id, code, status,
           stay_items(arrival, departure, removed_at))`,
      )
      .eq("guest_id", guestId)
      .eq("property_id", propertyId)
      .is("removed_at", null);
    if (error) return mapGuestStayError(error);
    const rows = z
      .array(
        z.object({
          role: z.enum(["primary", "additional"]),
          reservations: z.object({
            id: z.string(),
            code: z.string(),
            status: z.string(),
            stay_items: z.array(
              z.object({
                arrival: z.string(),
                departure: z.string(),
                removed_at: z.string().nullable(),
              }),
            ),
          }),
        }),
      )
      .safeParse(data);
    if (!rows.success) return unexpected();

    const stays: GuestStay[] = rows.data.map(({ role, reservations: r }) => {
      const items = r.stay_items.filter((i) => i.removed_at === null);
      const arrival = items.reduce<string | null>(
        (min, i) => (min === null || i.arrival < min ? i.arrival : min),
        null,
      );
      const departure = items.reduce<string | null>(
        (max, i) => (max === null || i.departure > max ? i.departure : max),
        null,
      );
      return {
        reservationId: r.id,
        code: r.code,
        status: r.status as ReservationStatus,
        role,
        arrival: arrival ? parseLocalDate(arrival) : null,
        departure: departure ? parseLocalDate(departure) : null,
      };
    });
    stays.sort((a, b) => ((a.arrival ?? "") < (b.arrival ?? "") ? 1 : -1));
    return { status: "ok", data: { ...summary, stays } };
  }

  async function listReservationGuests(
    reservationId: string,
  ): Promise<OperationResult<ReservationGuest[]>> {
    if (!uuid.safeParse(reservationId).success) {
      return {
        status: "not_found",
        code: "reservation_not_found",
        message: "La reserva no existe.",
      };
    }
    const { data, error } = await db
      .from("reservation_guests")
      .select("role, created_at, guests!inner(id, full_name, email, phone)")
      .eq("reservation_id", reservationId)
      .eq("property_id", propertyId)
      .is("removed_at", null)
      .order("created_at");
    if (error) return mapGuestStayError(error);
    const rows = z
      .array(
        z.object({
          role: z.enum(["primary", "additional"]),
          guests: z.object({
            id: z.string(),
            full_name: z.string(),
            email: z.string().nullable(),
            phone: z.string().nullable(),
          }),
        }),
      )
      .safeParse(data);
    if (!rows.success) return unexpected();
    return {
      status: "ok",
      data: rows.data
        .map(({ role, guests: g }) => ({
          guestId: g.id,
          fullName: g.full_name,
          email: g.email,
          phone: g.phone,
          role,
        }))
        .sort((a, b) => (a.role === b.role ? 0 : a.role === "primary" ? -1 : 1)),
    };
  }

  const mutationResult = z.object({
    guest_id: z.string(),
    revision: z.number(),
    replayed: z.boolean(),
  });

  async function createGuest(
    input: CreateGuestInput,
  ): Promise<OperationResult<GuestMutationResult>> {
    const fields = fieldsSchema.safeParse(input);
    if (!fields.success) return invalid(fields.error);
    if (!keySchema.safeParse(input.idempotencyKey).success) {
      return {
        status: "validation",
        code: "idempotency_key_invalid",
        message: "La solicitud no tiene un identificador válido. Recargue el formulario.",
      };
    }
    const f = fields.data;
    const { data, error } = await db.rpc("create_guest", {
      p_property_id: propertyId,
      p_idempotency_key: input.idempotencyKey,
      p_guest: { full_name: f.fullName, email: f.email, phone: f.phone, notes: f.notes },
    });
    if (error) return mapGuestStayError(error);
    const result = mutationResult.safeParse(data);
    if (!result.success) return unexpected();
    return {
      status: "ok",
      data: {
        guestId: result.data.guest_id,
        revision: result.data.revision,
        replayed: result.data.replayed,
      },
    };
  }

  async function updateGuest(
    input: UpdateGuestInput,
  ): Promise<OperationResult<GuestMutationResult>> {
    const fields = fieldsSchema.safeParse(input);
    if (!fields.success) return invalid(fields.error);
    const meta = z
      .object({
        guestId: uuid,
        expectedRevision: z.number().int().min(1),
        idempotencyKey: keySchema,
        reason: reasonSchema,
      })
      .safeParse(input);
    if (!meta.success) return invalid(meta.error);
    const f = fields.data;
    const { data, error } = await db.rpc("update_guest", {
      p_property_id: propertyId,
      p_guest_id: meta.data.guestId,
      p_expected_revision: meta.data.expectedRevision,
      p_idempotency_key: meta.data.idempotencyKey,
      p_reason: meta.data.reason,
      p_guest: { full_name: f.fullName, email: f.email, phone: f.phone, notes: f.notes },
    });
    if (error) return mapGuestStayError(error);
    const result = mutationResult.safeParse(data);
    if (!result.success) return unexpected();
    return {
      status: "ok",
      data: {
        guestId: result.data.guest_id,
        revision: result.data.revision,
        replayed: result.data.replayed,
      },
    };
  }

  async function setReservationGuest(
    input: SetReservationGuestInput,
  ): Promise<OperationResult<ReservationGuestResult>> {
    const meta = z
      .object({
        reservationId: uuid,
        guestId: uuid,
        expectedRevision: z.number().int().min(1),
        idempotencyKey: keySchema,
        reason: reasonSchema,
        linked: z.boolean(),
      })
      .safeParse(input);
    if (!meta.success) return invalid(meta.error);
    const v = meta.data;
    const { data, error } = await db.rpc("set_reservation_guest", {
      p_property_id: propertyId,
      p_reservation_id: v.reservationId,
      p_expected_revision: v.expectedRevision,
      p_idempotency_key: v.idempotencyKey,
      p_reason: v.reason,
      p_guest_id: v.guestId,
      p_linked: v.linked,
    });
    if (error) return mapGuestStayError(error);
    const result = z
      .object({
        reservation_id: z.string(),
        revision: z.number(),
        changed: z.boolean(),
        replayed: z.boolean(),
      })
      .safeParse(data);
    if (!result.success) return unexpected();
    return {
      status: "ok",
      data: {
        reservationId: result.data.reservation_id,
        revision: result.data.revision,
        changed: result.data.changed,
        replayed: result.data.replayed,
      },
    };
  }

  return {
    searchGuests,
    getGuest,
    listReservationGuests,
    createGuest,
    updateGuest,
    setReservationGuest,
  };
}

export type GuestService = ReturnType<typeof createGuestService>;
