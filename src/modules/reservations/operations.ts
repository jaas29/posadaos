import { z } from "zod";
import type {
  AssignReservationInput,
  ChangeReservationInput,
  ReservationMutationInput,
  ReservationMutationResult,
} from "@/contracts/reservations";
import type { OperationResult } from "@/contracts/result";
import type { AppSupabaseClient } from "@/platform/supabase/types";
import type { Json } from "@/platform/supabase/database.types";
import { mapReservationError } from "./errors";
import {
  assignSchema,
  blockSchema,
  changeSchema,
  invalidInput,
  inventoryBlockReadSchema,
  mutationSchema,
  type InventoryBlockInput,
} from "./validation";

export type { InventoryBlockInput } from "./validation";
const mutationResultSchema = z.object({
  reservation_id: z.uuid(),
  revision: z.number().int(),
  replayed: z.boolean(),
});
export function createMutationOperations(client: AppSupabaseClient, propertyId: string) {
  async function mutate(
    action: string,
    input: ReservationMutationInput,
    payload: Json = {},
  ): Promise<OperationResult<ReservationMutationResult>> {
    const parsed = mutationSchema.safeParse(input);
    if (!parsed.success) return invalidInput(parsed.error);
    const v = parsed.data;
    const { data, error } = await client.rpc("mutate_reservation", {
      p_property_id: propertyId,
      p_action: action,
      p_reservation_id: v.reservationId,
      p_expected_revision: v.expectedRevision,
      p_idempotency_key: v.idempotencyKey,
      p_reason: v.reason,
      p_payload: payload,
    });
    if (error) return mapReservationError(error);
    const result = mutationResultSchema.safeParse(data);
    if (!result.success)
      return mapReservationError({
        code: "unexpected_response",
        message: "mutation shape",
        details: "",
        hint: "",
      });
    return {
      status: "ok",
      data: {
        reservationId: result.data.reservation_id,
        revision: result.data.revision,
        replayed: result.data.replayed,
      },
    };
  }
  async function changeReservation(
    input: ChangeReservationInput,
  ): Promise<OperationResult<ReservationMutationResult>> {
    const parsed = changeSchema.safeParse(input);
    if (!parsed.success) return invalidInput(parsed.error);
    const value = parsed.data;
    return mutate("change", value, {
      ...(value.notes !== undefined ? { notes: value.notes } : {}),
      items: value.items.map((item) => ({
        id: item.id ?? null,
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
    });
  }
  async function cancelReservation(input: ReservationMutationInput) {
    return mutate("cancel", input);
  }
  async function assignReservation(
    input: AssignReservationInput,
  ): Promise<OperationResult<ReservationMutationResult>> {
    const parsed = assignSchema.safeParse(input);
    if (!parsed.success) return invalidInput(parsed.error);
    return mutate("assign", parsed.data, {
      stay_item_id: parsed.data.stayItemId,
      segments: parsed.data.segments.map((s) => ({
        room_id: s.roomId,
        arrival: s.arrival,
        departure: s.departure,
      })),
    });
  }
  async function confirmHold(input: ReservationMutationInput) {
    return mutate("confirm_hold", input);
  }
  async function releaseExpiredHolds(
    input: { limit?: number } = {},
  ): Promise<OperationResult<{ released: number; hasMore: boolean }>> {
    const parsed = z
      .object({ limit: z.number().int().min(1).max(100).default(100) })
      .safeParse(input);
    if (!parsed.success) return invalidInput(parsed.error);
    const { data, error } = await client.rpc("release_expired_holds", {
      p_property_id: propertyId,
      p_limit: parsed.data.limit,
    });
    if (error) return mapReservationError(error);
    const result = z.object({ released: z.number().int(), has_more: z.boolean() }).safeParse(data);
    if (!result.success)
      return mapReservationError({
        code: "unexpected_response",
        message: "expiry shape",
        details: "",
        hint: "",
      });
    return {
      status: "ok",
      data: { released: result.data.released, hasMore: result.data.has_more },
    };
  }
  async function setInventoryBlock(
    input: InventoryBlockInput,
  ): Promise<OperationResult<{ blockId: string; replayed: boolean }>> {
    const parsed = blockSchema.safeParse(input);
    if (!parsed.success) return invalidInput(parsed.error);
    const value = parsed.data;
    const { data, error } = await client.rpc("set_inventory_block", {
      p_property_id: propertyId,
      p_idempotency_key: value.idempotencyKey,
      p_reason: value.reason,
      p_blocked: value.blocked,
      ...(value.blocked
        ? { p_room_id: value.roomId, p_arrival: value.arrival, p_departure: value.departure }
        : { p_block_id: value.blockId }),
    });
    if (error) return mapReservationError(error);
    const result = z.object({ block_id: z.uuid(), replayed: z.boolean() }).safeParse(data);
    if (!result.success)
      return mapReservationError({
        code: "unexpected_response",
        message: "block shape",
        details: "",
        hint: "",
      });
    return {
      status: "ok",
      data: { blockId: result.data.block_id, replayed: result.data.replayed },
    };
  }
  async function listInventoryBlocks(input: { from: string; to: string; roomId?: string }) {
    const parsed = inventoryBlockReadSchema.safeParse(input);
    if (!parsed.success) return invalidInput(parsed.error);
    const value = parsed.data;
    let query = client
      .from("inventory_blocks")
      .select(
        "id, room_id, arrival, departure, reason, rooms!inventory_blocks_room_id_property_id_fkey(code)",
      )
      .eq("property_id", propertyId)
      .is("released_at", null)
      .lt("arrival", value.to)
      .gt("departure", value.from)
      .order("arrival", { ascending: true });
    if (value.roomId) query = query.eq("room_id", value.roomId);
    const { data, error } = await query;
    if (error) return mapReservationError(error);
    const result = z
      .array(
        z.object({
          id: z.uuid(),
          room_id: z.uuid(),
          arrival: z.string(),
          departure: z.string(),
          reason: z.string(),
          rooms: z.object({ code: z.string() }).nullable(),
        }),
      )
      .safeParse(data);
    if (!result.success || result.data.some((block) => !block.rooms))
      return mapReservationError({
        code: "unexpected_response",
        message: "inventory block shape",
        details: "",
        hint: "",
      });
    return {
      status: "ok" as const,
      data: result.data.map((block) => ({
        id: block.id,
        roomId: block.room_id,
        roomCode: block.rooms!.code,
        arrival: block.arrival as import("@/contracts/dates").LocalDate,
        departure: block.departure as import("@/contracts/dates").LocalDate,
        reason: block.reason,
      })),
    };
  }
  return {
    changeReservation,
    cancelReservation,
    assignReservation,
    confirmHold,
    releaseExpiredHolds,
    setInventoryBlock,
    listInventoryBlocks,
  };
}
