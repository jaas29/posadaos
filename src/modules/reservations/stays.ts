// Stay lifecycle: check-in/check-out through the reservation transaction. Room readiness
// (P06) and folio balances (P07) arrive through narrow database seams; when either is
// unknown the result asks for an explicit staff decision instead of assuming clean/zero.
import { z } from "zod";
import type { Actor } from "@/contracts/access";
import { parseLocalDate, type LocalDate } from "@/contracts/dates";
import { money, type Money } from "@/contracts/money";
import type { ExpectedFolioRevisions, FinanceReadService } from "@/contracts/finance";
import type { FailedResult, OperationResult } from "@/contracts/result";
import type { Json } from "@/platform/supabase/database.types";
import type { AppSupabaseClient } from "@/platform/supabase/types";
import { mapGuestStayError, parseDetails } from "./guest-stay-errors";

export type RoomReadiness = "clean" | "dirty" | "unknown" | "out_of_service";
export type SettlementState = "settled" | "outstanding" | "credit" | "unknown";

export interface StayRoomStatus {
  stayItemId: string;
  roomId: string | null;
  readiness: RoomReadiness | null;
}

export interface FolioBalance {
  folioId: string;
  /** Positive = owed by the guest; negative = credit. Never a fallback zero. */
  balance: Money;
  revision: number;
}

export interface StayEvent {
  action: "check_in" | "check_out";
  localDate: LocalDate;
  reason: string | null;
  decisions: Record<string, unknown>;
  occurredAt: string;
}

export interface TurnoverNeed {
  roomId: string;
  neededFrom: LocalDate;
  resolved: boolean;
}

export interface StayStatus {
  /** Property-local today. */
  today: LocalDate;
  /** Night whose room readiness is reported (today, or the first arrival if later). */
  night: LocalDate;
  unassignedItems: number;
  rooms: StayRoomStatus[];
  /** Folio balances from the finance module; null when finance data is unknown. */
  folios: FolioBalance[] | null;
  settlement: SettlementState;
  canOverrideSettlement: boolean;
  events: StayEvent[];
  turnoverNeeds: TurnoverNeed[];
}

/** A transition the module will not apply until staff record an explicit decision. */
export interface DecisionRequired {
  status: "decision_required";
  code: "readiness_decision_required" | "settlement_required" | "room_out_of_service";
  message: string;
  rooms?: { roomId: string; readiness: RoomReadiness }[];
  settlement?: SettlementState;
  folios?: FolioBalance[] | null;
}

export type StayResult<T> = OperationResult<T> | DecisionRequired;

export interface StayTransitionInput {
  reservationId: string;
  expectedRevision: number;
  idempotencyKey: string;
  /** Required whenever a decision is recorded. */
  reason?: string;
}

export interface CheckInInput extends StayTransitionInput {
  /** Rooms whose dirty/unknown readiness staff explicitly accept. */
  acceptedRooms?: string[];
}

export interface CheckOutInput extends StayTransitionInput {
  settlement?: "override" | "acknowledge_credit";
  /** Every folio revision staff reviewed; a change in between is a stale conflict. */
  folioRevisions: ExpectedFolioRevisions;
}

export interface StayTransitionResult {
  reservationId: string;
  revision: number;
  status: "in_house" | "checked_out";
  replayed: boolean;
}

const financeSchema = z.object({
  settlement: z.enum(["settled", "outstanding", "credit", "unknown"]),
  folios: z
    .array(
      z.object({
        folio_id: z.string(),
        currency: z.string(),
        balance_minor: z.string(),
        revision: z.number().int(),
      }),
    )
    .nullable()
    .optional(),
});

function toFolios(value: z.infer<typeof financeSchema>): FolioBalance[] | null {
  if (value.settlement === "unknown" || !value.folios) return null;
  return value.folios.map((f) => ({
    folioId: f.folio_id,
    balance: money(f.balance_minor, f.currency),
    revision: f.revision,
  }));
}

export function settlementOf(folios: FolioBalance[]): SettlementState {
  if (folios.some((f) => BigInt(f.balance.amountMinor) > 0n)) return "outstanding";
  if (folios.some((f) => BigInt(f.balance.amountMinor) < 0n)) return "credit";
  return "settled";
}

const READINESS = ["clean", "dirty", "unknown", "out_of_service"] as const;

function unexpected(): FailedResult {
  const correlationId = crypto.randomUUID();
  console.error("[stays] unexpected response", { correlationId });
  return {
    status: "retryable_failure",
    code: "unexpected_response",
    message: `Respuesta inesperada del servidor. Intente de nuevo (referencia ${correlationId.slice(0, 8)}).`,
    correlationId,
  };
}

const DECISION_MESSAGES: Record<DecisionRequired["code"], string> = {
  readiness_decision_required:
    "No hay confirmación de que la habitación esté lista. Revise y registre una decisión explícita con su motivo para continuar.",
  settlement_required:
    "El saldo de la reserva no está confirmado como pagado. La salida requiere una decisión registrada.",
  room_out_of_service:
    "Una habitación asignada está fuera de servicio. Mueva al huésped a otra habitación antes de registrar la entrada.",
};

function mapTransitionError(
  error: Parameters<typeof mapGuestStayError>[0],
): FailedResult | DecisionRequired {
  if (error.code === "PT409" && error.message in DECISION_MESSAGES) {
    const code = error.message as DecisionRequired["code"];
    const details = parseDetails(error.details);
    const result: DecisionRequired = {
      status: "decision_required",
      code,
      message: DECISION_MESSAGES[code],
    };
    if (Array.isArray(details)) {
      result.rooms = details.flatMap((d) =>
        d && typeof d === "object" && typeof d.room_id === "string"
          ? [
              {
                roomId: d.room_id as string,
                readiness: (READINESS as readonly string[]).includes(d.readiness)
                  ? (d.readiness as RoomReadiness)
                  : code === "room_out_of_service"
                    ? "out_of_service"
                    : "unknown",
              },
            ]
          : [],
      );
    } else {
      const finance = financeSchema.safeParse(details);
      if (finance.success) {
        result.settlement = finance.data.settlement;
        result.folios = toFolios(finance.data);
      }
    }
    return result;
  }
  if (error.code === "PT409" && error.message === "finance_unavailable") {
    return {
      status: "provider_pending",
      code: "finance_unavailable",
      message:
        "No hay un saldo confirmado y conciliado del folio. La salida no se puede registrar hasta que el módulo de finanzas confirme el saldo; no se asume saldo cero.",
    };
  }
  if (error.code === "PT409" && error.message === "finance_changed") {
    return {
      status: "conflict",
      code: "stale_revision",
      message:
        "El folio cambió mientras revisaba la salida. Revise el saldo actual antes de continuar.",
    };
  }
  return mapGuestStayError(error);
}

const transitionResult = z.object({
  reservation_id: z.string(),
  revision: z.number(),
  status: z.enum(["in_house", "checked_out"]),
  replayed: z.boolean(),
});

const transitionSchema = z.object({
  reservationId: z.uuid("La reserva no es válida."),
  expectedRevision: z.number().int().min(1, "La revisión de la reserva no es válida."),
  idempotencyKey: z.string().min(8).max(200),
  reason: z
    .string()
    .trim()
    .max(1000, "El motivo no puede superar 1000 caracteres.")
    .optional()
    .transform((v) => (v ? v : undefined)),
});

/**
 * `finance` is P07's pure FinanceReadService. Without it (P07 not integrated) or when its
 * read fails or is unreconciled, the balance is unknown and checkout stays unavailable.
 */
export function createStayService(
  client: AppSupabaseClient,
  actor: Actor,
  finance?: FinanceReadService,
) {
  const db = client;
  const propertyId = actor.property.id;

  async function readFinance(
    reservationId: string,
  ): Promise<{ folios: FolioBalance[] | null; settlement: SettlementState }> {
    if (!finance) return { folios: null, settlement: "unknown" };
    const summary = await finance.getReservationFinancialSummary(reservationId);
    // Only an explicit false is reconciled; anything else stays unknown.
    if (summary.status !== "ok" || summary.data.unreconciled !== false)
      return { folios: null, settlement: "unknown" };
    try {
      const folios = summary.data.folios.map((f) => ({
        folioId: f.folioId,
        balance: money(f.balanceMinor, f.currency),
        revision: f.revision,
      }));
      return { folios, settlement: settlementOf(folios) };
    } catch {
      return { folios: null, settlement: "unknown" };
    }
  }

  async function getStayStatus(reservationId: string): Promise<OperationResult<StayStatus>> {
    if (!z.uuid().safeParse(reservationId).success) {
      return {
        status: "not_found",
        code: "reservation_not_found",
        message: "La reserva no existe.",
      };
    }
    const [status, events, needs] = await Promise.all([
      db.rpc("read_stay_status", { p_property_id: propertyId, p_reservation_id: reservationId }),
      db
        .from("stay_events")
        .select("action, local_date, reason, decisions, occurred_at")
        .eq("reservation_id", reservationId)
        .eq("property_id", propertyId)
        .order("occurred_at"),
      db
        .from("room_turnover_needs")
        .select("room_id, needed_from, resolved_at")
        .eq("reservation_id", reservationId)
        .eq("property_id", propertyId),
    ]);
    if (status.error) return mapGuestStayError(status.error);
    if (events.error) return mapGuestStayError(events.error);
    if (needs.error) return mapGuestStayError(needs.error);

    const parsed = z
      .object({
        today: z.string(),
        night: z.string().nullable(),
        unassigned_items: z.number(),
        rooms: z.array(
          z.object({
            stay_item_id: z.string(),
            room_id: z.string().nullable(),
            readiness: z.enum(READINESS).nullable(),
          }),
        ),
        can_override_settlement: z.boolean(),
      })
      .safeParse(status.data);
    const parsedEvents = z
      .array(
        z.object({
          action: z.enum(["check_in", "check_out"]),
          local_date: z.string(),
          reason: z.string().nullable(),
          decisions: z.record(z.string(), z.unknown()),
          occurred_at: z.string(),
        }),
      )
      .safeParse(events.data);
    const parsedNeeds = z
      .array(
        z.object({
          room_id: z.string(),
          needed_from: z.string(),
          resolved_at: z.string().nullable(),
        }),
      )
      .safeParse(needs.data);
    if (!parsed.success || !parsedEvents.success || !parsedNeeds.success) return unexpected();

    const finance = await readFinance(reservationId);
    const today = parseLocalDate(parsed.data.today);
    return {
      status: "ok",
      data: {
        today,
        night: parsed.data.night ? parseLocalDate(parsed.data.night) : today,
        unassignedItems: parsed.data.unassigned_items,
        rooms: parsed.data.rooms.map((r) => ({
          stayItemId: r.stay_item_id,
          roomId: r.room_id,
          readiness: r.readiness,
        })),
        ...finance,
        canOverrideSettlement: parsed.data.can_override_settlement,
        events: parsedEvents.data.map((e) => ({
          action: e.action,
          localDate: parseLocalDate(e.local_date),
          reason: e.reason,
          decisions: e.decisions,
          occurredAt: e.occurred_at,
        })),
        turnoverNeeds: parsedNeeds.data.map((n) => ({
          roomId: n.room_id,
          neededFrom: parseLocalDate(n.needed_from),
          resolved: n.resolved_at !== null,
        })),
      },
    };
  }

  async function transition(
    action: "check_in" | "check_out",
    input: StayTransitionInput,
    decisions: { [key: string]: Json },
  ): Promise<StayResult<StayTransitionResult>> {
    const parsed = transitionSchema.safeParse(input);
    if (!parsed.success) {
      const issue = parsed.error.issues[0]!;
      return {
        status: "validation",
        code: "invalid_input",
        message: issue.message,
        field: issue.path.join("."),
      };
    }
    const v = parsed.data;
    if (("readiness" in decisions || "settlement" in decisions) && !v.reason) {
      return {
        status: "validation",
        code: "decision_reason_required",
        message: "Indique el motivo de la decisión.",
        field: "reason",
      };
    }
    const { data, error } = await db.rpc("transition_stay", {
      p_property_id: propertyId,
      p_reservation_id: v.reservationId,
      p_action: action,
      p_expected_revision: v.expectedRevision,
      p_idempotency_key: v.idempotencyKey,
      p_reason: v.reason,
      p_decisions: decisions,
    });
    if (error) return mapTransitionError(error);
    const result = transitionResult.safeParse(data);
    if (!result.success) return unexpected();
    return {
      status: "ok",
      data: {
        reservationId: result.data.reservation_id,
        revision: result.data.revision,
        status: result.data.status,
        replayed: result.data.replayed,
      },
    };
  }

  function checkIn(input: CheckInInput) {
    const accepted = [...new Set(input.acceptedRooms ?? [])].sort();
    return transition(
      "check_in",
      input,
      accepted.length
        ? { readiness: Object.fromEntries(accepted.map((id) => [id, "accept"])) }
        : {},
    );
  }

  function checkOut(input: CheckOutInput) {
    return transition("check_out", input, {
      ...(input.settlement ? { settlement: input.settlement } : {}),
      folio_revisions: Object.fromEntries(input.folioRevisions.map((f) => [f.folioId, f.revision])),
    });
  }

  return { getStayStatus, checkIn, checkOut };
}

export type StayService = ReturnType<typeof createStayService>;
