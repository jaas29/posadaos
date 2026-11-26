"use server";

import type { Route } from "next";
import { redirect } from "next/navigation";
import { authorize } from "@/modules/access";
import type { DecisionRequired } from "@/modules/reservations";
import { failureState, type WorkspaceFormState } from "../../_lib/form-state";
import { requireGuestStaff } from "../../../huespedes/_lib/services";

export type StayFormState = WorkspaceFormState & {
  decision?: Pick<DecisionRequired, "code" | "message" | "rooms" | "settlement">;
};

const text = (formData: FormData, name: string) => String(formData.get(name) ?? "");
const freshKey = () => crypto.randomUUID();

function common(formData: FormData) {
  return {
    reservationId: text(formData, "reservationId"),
    expectedRevision: text(formData, "expectedRevision"),
    idempotencyKey: text(formData, "idempotencyKey"),
    reason: text(formData, "reason").trim(),
  };
}

function prefixed(formData: FormData, prefix: string) {
  return [...formData.keys()]
    .filter((k) => k.startsWith(prefix))
    .map((k) => k.slice(prefix.length));
}

async function context(values: Record<string, string>) {
  const ctx = await requireGuestStaff();
  if (!authorize(ctx.actor, "reservations.manage")) {
    return {
      denied: {
        status: "error",
        tone: "denied",
        code: "permission_denied",
        message: "No tiene permiso para registrar entradas o salidas en este hotel.",
        idempotencyKey: values.idempotencyKey,
        values,
      } satisfies StayFormState,
    };
  }
  return { ctx };
}

async function withRevision(state: StayFormState, reservationId: string): Promise<StayFormState> {
  if (state.tone !== "stale") return state;
  const { reservations } = await requireGuestStaff();
  const current = await reservations.getReservation(reservationId);
  return current.status === "ok" ? { ...state, currentRevision: current.data.revision } : state;
}

const done = (reservationId: string, resultado: string) =>
  redirect(`/reservas/${reservationId}/estadia?resultado=${resultado}` as Route);

export async function checkInAction(
  _previous: StayFormState,
  formData: FormData,
): Promise<StayFormState> {
  const values = { ...common(formData) };
  const accepted = prefixed(formData, "accept.");
  for (const room of accepted) Object.assign(values, { [`accept.${room}`]: "si" });
  const { ctx, denied } = await context(values);
  if (!ctx) return denied;
  const result = await ctx.stays.checkIn({
    reservationId: values.reservationId,
    expectedRevision: Number(values.expectedRevision),
    idempotencyKey: values.idempotencyKey,
    reason: values.reason || undefined,
    acceptedRooms: accepted,
  });
  if (result.status === "ok")
    done(values.reservationId, result.data.replayed ? "repetida" : "entrada");
  if (result.status === "decision_required") {
    return {
      status: "error",
      tone: "conflict",
      code: result.code,
      message: result.message,
      decision: { code: result.code, message: result.message, rooms: result.rooms },
      idempotencyKey: freshKey(),
      values,
    };
  }
  if (result.status === "ok") return { status: "idle" };
  return withRevision(failureState(result, values, freshKey), values.reservationId);
}

export async function checkOutAction(
  _previous: StayFormState,
  formData: FormData,
): Promise<StayFormState> {
  const values: Record<string, string> = {
    ...common(formData),
    settlement: text(formData, "settlement"),
  };
  const folioRevisions = prefixed(formData, "folio.").map((folioId) => ({
    folioId,
    revision: Number(formData.get(`folio.${folioId}`)),
  }));
  const { ctx, denied } = await context(values);
  if (!ctx) return denied;
  const settlement =
    values.settlement === "override" || values.settlement === "acknowledge_credit"
      ? values.settlement
      : undefined;
  const result = await ctx.stays.checkOut({
    reservationId: values.reservationId!,
    expectedRevision: Number(values.expectedRevision),
    idempotencyKey: values.idempotencyKey!,
    reason: values.reason || undefined,
    settlement,
    folioRevisions,
  });
  if (result.status === "ok")
    done(values.reservationId!, result.data.replayed ? "repetida" : "salida");
  if (result.status === "decision_required") {
    return {
      status: "error",
      tone: "conflict",
      code: result.code,
      message: result.message,
      decision: { code: result.code, message: result.message, settlement: result.settlement },
      idempotencyKey: freshKey(),
      values,
    };
  }
  if (result.status === "provider_pending") {
    return {
      status: "error",
      tone: "unavailable",
      code: result.code,
      message: result.message,
      idempotencyKey: freshKey(),
      values,
    };
  }
  if (result.status === "ok") return { status: "idle" };
  return withRevision(failureState(result, values, freshKey), values.reservationId!);
}

export async function reservationGuestAction(
  _previous: StayFormState,
  formData: FormData,
): Promise<StayFormState> {
  const values: Record<string, string> = {
    ...common(formData),
    guestId: text(formData, "guestId"),
    linked: text(formData, "linked"),
  };
  const { ctx, denied } = await context(values);
  if (!ctx) return denied;
  const result = await ctx.guests.setReservationGuest({
    reservationId: values.reservationId!,
    expectedRevision: Number(values.expectedRevision),
    idempotencyKey: values.idempotencyKey!,
    reason: values.reason!,
    guestId: values.guestId!,
    linked: values.linked === "si",
  });
  if (result.status === "ok") {
    done(
      values.reservationId!,
      result.data.replayed
        ? "repetida"
        : !result.data.changed
          ? "sin-cambios"
          : values.linked === "si"
            ? "vinculado"
            : "desvinculado",
    );
  }
  if (result.status === "ok") return { status: "idle" };
  return withRevision(failureState(result, values, freshKey), values.reservationId!);
}
