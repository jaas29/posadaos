// Operations module public interface: cleaning/maintenance tasks, explicit room readiness
// and dated out-of-service periods. Out-of-service periods go through the reservation
// module's public setInventoryBlock (it owns inventory locks and conflicts); readiness
// writes go through the agreed record_room_readiness seam. Completing a cleaning task
// never makes a room ready or sellable by itself.
import { z } from "zod";
import type { Actor } from "@/contracts/access";
import { addDays, nightsBetween, parseLocalDate, type LocalDate } from "@/contracts/dates";
import type { CalendarEntry, CalendarView, InventoryBlockSummary } from "@/contracts/reservations";
import type { FailedResult, OperationResult } from "@/contracts/result";
import type { InventoryBlockInput } from "@/modules/reservations";
import type { AppSupabaseClient } from "@/platform/supabase/types";
import type { Json } from "@/platform/supabase/database.types";
import { mapOperationsError } from "./errors";
import {
  blockRangeSchema,
  createTaskSchema,
  invalid,
  readinessSchema,
  releaseBlockSchema,
  taskActionSchema,
  type BlockRangeInput,
  type CreateTaskInput,
  type ReadinessInput,
  type TaskActionInput,
  type TaskKind,
  type TaskStatus,
} from "./validation";

export * from "./validation";
export { mapOperationsError } from "./errors";

export type RoomReadiness = "clean" | "dirty" | "unknown" | "out_of_service";

/** The reservation-module operations P06 depends on (public interface only). */
export interface ReservationPort {
  getCalendar(range: { from: LocalDate; to: LocalDate }): Promise<OperationResult<CalendarView>>;
  setInventoryBlock(
    input: InventoryBlockInput,
  ): Promise<OperationResult<{ blockId: string; replayed: boolean }>>;
  listInventoryBlocks(input: {
    from: LocalDate;
    to: LocalDate;
    roomId?: string;
  }): Promise<OperationResult<InventoryBlockSummary[]>>;
}

export interface StaffMember {
  membershipId: string;
  displayName: string;
  role: string;
}

export interface OperationsTask {
  id: string;
  kind: TaskKind;
  roomId: string | null;
  title: string;
  details: string | null;
  dueDate: LocalDate | null;
  status: TaskStatus;
  assigneeMembershipId: string | null;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

export interface TaskEvent {
  action: "created" | "assigned" | "started" | "completed" | "cancelled" | "reopened";
  fromStatus: TaskStatus | null;
  toStatus: TaskStatus;
  assigneeMembershipId: string | null;
  reason: string | null;
  actorId: string;
  occurredAt: string;
}

export interface TaskMutationResult {
  taskId: string;
  status: TaskStatus;
  revision: number;
  replayed: boolean;
}

export interface RoomBoardRow {
  roomId: string;
  readiness: RoomReadiness;
  openTurnoverNeeds: number;
  lastRecord: {
    state: "clean" | "dirty";
    effectiveFrom: LocalDate;
    reason: string;
    recordedAt: string;
    taskId: string | null;
  } | null;
}

export type InventoryBlock = InventoryBlockSummary;

/** A stay that prevents a block, shown to staff; it is never changed by the block attempt. */
export interface BlockConflict {
  reservationId: string;
  code: string;
  guestName: string;
  roomId: string | null;
  arrival: LocalDate;
  departure: LocalDate;
}

const taskRow = z.object({
  id: z.string(),
  kind: z.enum(["cleaning", "maintenance"]),
  room_id: z.string().nullable(),
  title: z.string(),
  details: z.string().nullable(),
  due_date: z.string().nullable(),
  status: z.enum(["open", "in_progress", "done", "cancelled"]),
  assignee_membership_id: z.string().nullable(),
  revision: z.number(),
  created_at: z.string(),
  updated_at: z.string(),
});
const TASK_COLUMNS =
  "id, kind, room_id, title, details, due_date, status, assignee_membership_id, revision, created_at, updated_at";

function toTask(row: z.infer<typeof taskRow>): OperationsTask {
  return {
    id: row.id,
    kind: row.kind,
    roomId: row.room_id,
    title: row.title,
    details: row.details,
    dueDate: row.due_date ? parseLocalDate(row.due_date) : null,
    status: row.status,
    assigneeMembershipId: row.assignee_membership_id,
    revision: row.revision,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function unexpected(): FailedResult {
  const correlationId = crypto.randomUUID();
  console.error("[operations] unexpected response", { correlationId });
  return {
    status: "retryable_failure",
    code: "unexpected_response",
    message: `Respuesta inesperada del servidor. Intente de nuevo (referencia ${correlationId.slice(0, 8)}).`,
    correlationId,
  };
}

const mutationResult = z.object({
  task_id: z.string(),
  status: z.enum(["open", "in_progress", "done", "cancelled"]),
  revision: z.number(),
  replayed: z.boolean(),
});

/** Stays that overlap [arrival, departure) in the room, or unassigned stays of its type. */
export function blockConflicts(
  entries: CalendarEntry[],
  room: { id: string; roomTypeId: string },
  range: { arrival: LocalDate; departure: LocalDate },
  includeUnassigned: boolean,
): BlockConflict[] {
  const seen = new Set<string>();
  return entries
    .filter(
      (e) =>
        e.arrival < range.departure &&
        range.arrival < e.departure &&
        (e.roomId === room.id ||
          (includeUnassigned && e.roomId === null && e.roomTypeId === room.roomTypeId)),
    )
    .filter((e) => {
      const key = `${e.stayItemId}:${e.arrival}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .map((e) => ({
      reservationId: e.reservationId,
      code: e.code,
      guestName: e.guestName,
      roomId: e.roomId,
      arrival: e.arrival,
      departure: e.departure,
    }));
}

export function createOperationsService(
  client: AppSupabaseClient,
  actor: Actor,
  reservations: ReservationPort,
) {
  const db = client;
  const propertyId = actor.property.id;

  async function listStaff(): Promise<OperationResult<StaffMember[]>> {
    const { data, error } = await db.rpc("list_operations_staff", { p_property_id: propertyId });
    if (error) return mapOperationsError(error);
    const rows = z
      .array(z.object({ membership_id: z.string(), display_name: z.string(), role: z.string() }))
      .safeParse(data);
    if (!rows.success) return unexpected();
    return {
      status: "ok",
      data: rows.data.map((r) => ({
        membershipId: r.membership_id,
        displayName: r.display_name,
        role: r.role,
      })),
    };
  }

  async function listTasks(
    filter: { status?: TaskStatus[]; roomId?: string } = {},
  ): Promise<OperationResult<OperationsTask[]>> {
    let query = db.from("operations_tasks").select(TASK_COLUMNS).eq("property_id", propertyId);
    if (filter.status?.length) query = query.in("status", filter.status);
    if (filter.roomId) query = query.eq("room_id", filter.roomId);
    const { data, error } = await query.order("created_at", { ascending: false }).limit(200);
    if (error) return mapOperationsError(error);
    const rows = z.array(taskRow).safeParse(data);
    if (!rows.success) return unexpected();
    return { status: "ok", data: rows.data.map(toTask) };
  }

  async function getTask(
    taskId: string,
  ): Promise<OperationResult<OperationsTask & { events: TaskEvent[] }>> {
    const notFound: OperationResult<never> = {
      status: "not_found",
      code: "task_not_found",
      message: "La tarea no existe.",
    };
    if (!z.uuid().safeParse(taskId).success) return notFound;
    const [task, events] = await Promise.all([
      db
        .from("operations_tasks")
        .select(TASK_COLUMNS)
        .eq("id", taskId)
        .eq("property_id", propertyId)
        .maybeSingle(),
      db
        .from("operations_task_events")
        .select(
          "action, from_status, to_status, assignee_membership_id, reason, actor_id, occurred_at, id",
        )
        .eq("task_id", taskId)
        .eq("property_id", propertyId)
        .order("id"),
    ]);
    if (task.error) return mapOperationsError(task.error);
    if (events.error) return mapOperationsError(events.error);
    if (!task.data) return notFound;
    const row = taskRow.safeParse(task.data);
    const rows = z
      .array(
        z.object({
          action: z.enum(["created", "assigned", "started", "completed", "cancelled", "reopened"]),
          from_status: z.enum(["open", "in_progress", "done", "cancelled"]).nullable(),
          to_status: z.enum(["open", "in_progress", "done", "cancelled"]),
          assignee_membership_id: z.string().nullable(),
          reason: z.string().nullable(),
          actor_id: z.string(),
          occurred_at: z.string(),
        }),
      )
      .safeParse(events.data);
    if (!row.success || !rows.success) return unexpected();
    return {
      status: "ok",
      data: {
        ...toTask(row.data),
        events: rows.data.map((e) => ({
          action: e.action,
          fromStatus: e.from_status,
          toStatus: e.to_status,
          assigneeMembershipId: e.assignee_membership_id,
          reason: e.reason,
          actorId: e.actor_id,
          occurredAt: e.occurred_at,
        })),
      },
    };
  }

  async function mutate(
    action: "create" | "assign" | "start" | "complete" | "cancel" | "reopen",
    key: string,
    payload: Json,
  ): Promise<OperationResult<TaskMutationResult>> {
    const { data, error } = await db.rpc("operations_mutate", {
      p_property_id: propertyId,
      p_action: action,
      p_idempotency_key: key,
      p_payload: payload,
    });
    if (error) return mapOperationsError(error);
    const result = mutationResult.safeParse(data);
    if (!result.success) return unexpected();
    return {
      status: "ok",
      data: {
        taskId: result.data.task_id,
        status: result.data.status,
        revision: result.data.revision,
        replayed: result.data.replayed,
      },
    };
  }

  async function createTask(input: CreateTaskInput) {
    const parsed = createTaskSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const v = parsed.data;
    return mutate("create", v.idempotencyKey, {
      kind: v.kind,
      room_id: v.roomId ?? null,
      title: v.title,
      details: v.details ?? null,
      due_date: v.dueDate ?? null,
      assignee_membership_id: v.assigneeMembershipId ?? null,
    });
  }

  async function updateTask(input: TaskActionInput) {
    const parsed = taskActionSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const v = parsed.data;
    return mutate(v.action, v.idempotencyKey, {
      task_id: v.taskId,
      expected_revision: v.expectedRevision,
      ...(v.reason ? { reason: v.reason } : {}),
      ...(v.action === "assign" ? { assignee_membership_id: v.assigneeMembershipId ?? null } : {}),
    });
  }

  async function readRoomBoard(night: LocalDate): Promise<OperationResult<RoomBoardRow[]>> {
    const { data, error } = await db.rpc("read_room_readiness", {
      p_property_id: propertyId,
      p_night: night,
    });
    if (error) return mapOperationsError(error);
    const rows = z
      .array(
        z.object({
          room_id: z.string(),
          readiness: z.enum(["clean", "dirty", "unknown", "out_of_service"]),
          open_turnover_needs: z.number(),
          last_record: z
            .object({
              state: z.enum(["clean", "dirty"]),
              reason: z.string(),
              effective_from: z.string(),
              recorded_at: z.string(),
              task_id: z.string().nullable(),
            })
            .nullable(),
        }),
      )
      .safeParse(data);
    if (!rows.success) return unexpected();
    return {
      status: "ok",
      data: rows.data.map((r) => ({
        roomId: r.room_id,
        readiness: r.readiness,
        openTurnoverNeeds: r.open_turnover_needs,
        lastRecord: r.last_record
          ? {
              state: r.last_record.state,
              effectiveFrom: parseLocalDate(r.last_record.effective_from),
              reason: r.last_record.reason,
              recordedAt: r.last_record.recorded_at,
              taskId: r.last_record.task_id,
            }
          : null,
      })),
    };
  }

  async function recordRoomReadiness(input: ReadinessInput): Promise<
    OperationResult<{
      roomId: string;
      state: "clean" | "dirty";
      turnoverNeedsResolved: number;
      replayed: boolean;
    }>
  > {
    const parsed = readinessSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const v = parsed.data;
    const { data, error } = await db.rpc("record_room_readiness", {
      p_property_id: propertyId,
      p_room_id: v.roomId,
      p_state: v.state,
      p_idempotency_key: v.idempotencyKey,
      p_reason: v.reason,
      ...(v.taskId ? { p_task_id: v.taskId } : {}),
    });
    if (error) return mapOperationsError(error);
    const result = z
      .object({
        room_id: z.string(),
        state: z.enum(["clean", "dirty"]),
        turnover_needs_resolved: z.number(),
        replayed: z.boolean(),
      })
      .safeParse(data);
    if (!result.success) return unexpected();
    return {
      status: "ok",
      data: {
        roomId: result.data.room_id,
        state: result.data.state,
        turnoverNeedsResolved: result.data.turnover_needs_resolved,
        replayed: result.data.replayed,
      },
    };
  }

  /** Active out-of-service periods overlapping [from, to), via the reservation module. */
  function listBlocks(range: { from: LocalDate; to: LocalDate; roomId?: string }) {
    return reservations.listInventoryBlocks(range);
  }

  /** Stays in the way of a block, read through the calendar interface in ≤62-night windows. */
  async function findConflicts(
    room: { id: string; roomTypeId: string },
    range: { arrival: LocalDate; departure: LocalDate },
    includeUnassigned: boolean,
  ): Promise<BlockConflict[] | null> {
    const conflicts: BlockConflict[] = [];
    for (let from = range.arrival; from < range.departure; from = addDays(from, 62)) {
      const to = nightsBetween(from, range.departure) > 62 ? addDays(from, 62) : range.departure;
      const view = await reservations.getCalendar({ from, to });
      if (view.status !== "ok") return null;
      conflicts.push(...blockConflicts(view.data.entries, room, range, includeUnassigned));
    }
    return conflicts.filter(
      (c, i) =>
        conflicts.findIndex(
          (o) => o.reservationId === c.reservationId && o.arrival === c.arrival,
        ) === i,
    );
  }

  /**
   * Marks a room out of service for [arrival, departure) through the reservation module.
   * A conflict leaves every stay untouched and returns the stays that must be resolved.
   */
  async function blockRoom(
    input: BlockRangeInput & { roomTypeId: string },
  ): Promise<OperationResult<{ blockId: string; replayed: boolean }>> {
    const parsed = blockRangeSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const v = parsed.data;
    const result = await reservations.setInventoryBlock({
      blocked: true,
      roomId: v.roomId,
      arrival: v.arrival,
      departure: v.departure,
      idempotencyKey: v.idempotencyKey,
      reason: v.reason,
    });
    if (result.status !== "conflict") {
      if (result.status === "validation" && result.code === "block_invalid") {
        return mapOperationsError({
          code: "PT422",
          message: "validation_failed",
          details: "block_invalid",
          hint: "",
        });
      }
      return result;
    }
    const conflicts = await findConflicts(
      { id: v.roomId, roomTypeId: input.roomTypeId },
      v,
      result.code === "inventory_unavailable",
    );
    return {
      status: "conflict",
      code: result.code,
      message:
        result.code === "room_unavailable"
          ? "La habitación tiene estadías asignadas en esas fechas. Mueva o resuelva esas estadías antes de bloquearla; no se cambió ninguna reserva."
          : result.code === "inventory_unavailable"
            ? "Bloquear la habitación dejaría sin disponibilidad a reservas ya confirmadas de ese tipo. Resuelva primero esas reservas; no se cambió ninguna."
            : result.message,
      details: { conflicts, shortage: result.details ?? null },
    };
  }

  async function releaseBlock(input: z.input<typeof releaseBlockSchema>) {
    const parsed = releaseBlockSchema.safeParse(input);
    if (!parsed.success) return invalid(parsed.error);
    const result = await reservations.setInventoryBlock({ blocked: false, ...parsed.data });
    if (result.status === "validation" && result.code === "block_released") {
      return mapOperationsError({
        code: "PT422",
        message: "validation_failed",
        details: "block_released",
        hint: "",
      });
    }
    return result;
  }

  return {
    listStaff,
    listTasks,
    getTask,
    createTask,
    updateTask,
    readRoomBoard,
    recordRoomReadiness,
    listBlocks,
    blockRoom,
    releaseBlock,
  };
}

export type OperationsService = ReturnType<typeof createOperationsService>;
