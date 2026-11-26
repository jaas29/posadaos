"use server";

import type { Route } from "next";
import { redirect } from "next/navigation";
import { authorize } from "@/modules/access";
import { TASK_ACTIONS, type TaskAction } from "@/modules/operations";
import { deniedState, opsFailure, type OpsFormState } from "./form-state";
import { requireOperationsStaff } from "./services";

const values = (formData: FormData) =>
  Object.fromEntries([...formData.entries()].map(([k, v]) => [k, String(v)])) as Record<
    string,
    string
  >;

async function staff(
  permission: "operations.manage" | "reservations.manage",
  v: Record<string, string>,
) {
  const ctx = await requireOperationsStaff();
  if (!authorize(ctx.actor, "operations.manage") || !authorize(ctx.actor, permission)) {
    return { denied: deniedState(v, "No tiene permiso para esta operación en este hotel.") };
  }
  return { ctx };
}

export async function createTaskAction(
  _prev: OpsFormState,
  formData: FormData,
): Promise<OpsFormState> {
  const v = values(formData);
  const { ctx, denied } = await staff("operations.manage", v);
  if (!ctx) return denied;
  const result = await ctx.operations.createTask({
    idempotencyKey: v.idempotencyKey ?? "",
    kind: v.kind as "cleaning",
    roomId: v.roomId,
    title: v.title ?? "",
    details: v.details,
    dueDate: v.dueDate,
    assigneeMembershipId: v.assigneeMembershipId,
  });
  if (result.status !== "ok") return opsFailure(result, v);
  redirect(
    `/operaciones/tareas/${result.data.taskId}?resultado=${result.data.replayed ? "repetida" : "creada"}` as Route,
  );
}

export async function taskAction(_prev: OpsFormState, formData: FormData): Promise<OpsFormState> {
  const v = values(formData);
  const { ctx, denied } = await staff("operations.manage", v);
  if (!ctx) return denied;
  const action = (TASK_ACTIONS as readonly string[]).includes(v.action ?? "")
    ? (v.action as TaskAction)
    : "start";
  const result = await ctx.operations.updateTask({
    action,
    taskId: v.taskId ?? "",
    expectedRevision: Number(v.expectedRevision),
    idempotencyKey: v.idempotencyKey ?? "",
    reason: v.reason,
    ...(action === "assign" ? { assigneeMembershipId: v.assigneeMembershipId || null } : {}),
  });
  if (result.status !== "ok") return opsFailure(result, v);
  redirect(
    `/operaciones/tareas/${result.data.taskId}?resultado=${result.data.replayed ? "repetida" : action}` as Route,
  );
}

export async function readinessAction(
  _prev: OpsFormState,
  formData: FormData,
): Promise<OpsFormState> {
  const v = values(formData);
  const { ctx, denied } = await staff("operations.manage", v);
  if (!ctx) return denied;
  const result = await ctx.operations.recordRoomReadiness({
    idempotencyKey: v.idempotencyKey ?? "",
    roomId: v.roomId ?? "",
    state: v.state === "dirty" ? "dirty" : "clean",
    reason: v.reason ?? "",
    taskId: v.taskId,
  });
  if (result.status !== "ok") return opsFailure(result, v);
  redirect(
    `/operaciones/habitaciones/${result.data.roomId}?resultado=${result.data.replayed ? "repetida" : result.data.state === "clean" ? "lista" : "pendiente"}` as Route,
  );
}

export async function blockAction(_prev: OpsFormState, formData: FormData): Promise<OpsFormState> {
  const v = values(formData);
  const { ctx, denied } = await staff("reservations.manage", v);
  if (!ctx) return denied;
  const rooms = await ctx.loadRooms();
  const room = rooms?.find((r) => r.id === v.roomId);
  if (!room)
    return opsFailure(
      {
        status: "validation",
        code: "room_invalid",
        message: "Seleccione una habitación.",
        field: "roomId",
      },
      v,
    );
  const result = await ctx.operations.blockRoom({
    idempotencyKey: v.idempotencyKey ?? "",
    roomId: room.id,
    roomTypeId: room.roomTypeId,
    arrival: v.arrival ?? "",
    departure: v.departure ?? "",
    reason: v.reason ?? "",
  });
  if (result.status !== "ok") return opsFailure(result, v);
  redirect(
    `/operaciones/bloqueos?resultado=${result.data.replayed ? "repetida" : "bloqueada"}` as Route,
  );
}

export async function releaseBlockAction(
  _prev: OpsFormState,
  formData: FormData,
): Promise<OpsFormState> {
  const v = values(formData);
  const { ctx, denied } = await staff("reservations.manage", v);
  if (!ctx) return denied;
  const result = await ctx.operations.releaseBlock({
    idempotencyKey: v.idempotencyKey ?? "",
    blockId: v.blockId ?? "",
    reason: v.reason ?? "",
  });
  if (result.status !== "ok") return opsFailure(result, v);
  redirect(
    `/operaciones/bloqueos?resultado=${result.data.replayed ? "repetida" : "liberada"}` as Route,
  );
}
