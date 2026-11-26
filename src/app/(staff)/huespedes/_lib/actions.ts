"use server";

import type { Route } from "next";
import { redirect } from "next/navigation";
import { authorize } from "@/modules/access";
import { failureState, type WorkspaceFormState } from "../../reservas/_lib/form-state";
import { requireGuestStaff } from "./services";

const text = (formData: FormData, name: string) => String(formData.get(name) ?? "");
const freshKey = () => crypto.randomUUID();

function guestValues(formData: FormData) {
  return {
    idempotencyKey: text(formData, "idempotencyKey"),
    guestId: text(formData, "guestId"),
    expectedRevision: text(formData, "expectedRevision"),
    reason: text(formData, "reason"),
    fullName: text(formData, "fullName"),
    email: text(formData, "email"),
    phone: text(formData, "phone"),
    notes: text(formData, "notes"),
    returnTo: text(formData, "returnTo"),
  };
}

const denied = (values: Record<string, string>): WorkspaceFormState => ({
  status: "error",
  tone: "denied",
  code: "permission_denied",
  message: "No tiene permiso para modificar huéspedes en este hotel.",
  idempotencyKey: values.idempotencyKey,
  values,
});

/** Only reservation stay pages are accepted as return targets. */
function safeReturn(value: string): string | null {
  return /^\/reservas\/[0-9a-f-]{36}\/estadia$/.test(value) ? value : null;
}

export async function createGuestAction(_previous: WorkspaceFormState, formData: FormData) {
  const { actor, guests } = await requireGuestStaff();
  const values = guestValues(formData);
  if (!authorize(actor, "reservations.manage")) return denied(values);
  const result = await guests.createGuest({
    idempotencyKey: values.idempotencyKey,
    fullName: values.fullName,
    email: values.email,
    phone: values.phone,
    notes: values.notes,
  });
  if (result.status !== "ok") return failureState(result, values, freshKey);
  const back = safeReturn(values.returnTo);
  redirect(
    (back
      ? `${back}?huesped=${encodeURIComponent(values.fullName)}&creado=${result.data.guestId}`
      : `/huespedes/${result.data.guestId}?resultado=${result.data.replayed ? "repetido" : "creado"}`) as Route,
  );
}

export async function updateGuestAction(_previous: WorkspaceFormState, formData: FormData) {
  const { actor, guests } = await requireGuestStaff();
  const values = guestValues(formData);
  if (!authorize(actor, "reservations.manage")) return denied(values);
  const result = await guests.updateGuest({
    guestId: values.guestId,
    expectedRevision: Number(values.expectedRevision),
    idempotencyKey: values.idempotencyKey,
    reason: values.reason,
    fullName: values.fullName,
    email: values.email,
    phone: values.phone,
    notes: values.notes,
  });
  if (result.status === "ok") {
    redirect(
      `/huespedes/${values.guestId}?resultado=${result.data.replayed ? "repetido" : "actualizado"}` as Route,
    );
  }
  const state = failureState(result, values, freshKey);
  if (state.tone === "stale") {
    const current = await guests.getGuest(values.guestId);
    if (current.status === "ok") return { ...state, currentRevision: current.data.revision };
  }
  return state;
}
