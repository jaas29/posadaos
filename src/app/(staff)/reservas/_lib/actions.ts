"use server";

import type { Route } from "next";
import { redirect } from "next/navigation";
import { authorize } from "@/modules/access";
import { requireStaff } from "../../staff-context";
import type { WorkspaceFormState } from "./form-state";
import { getRateContext } from "../../tarifas/_lib/context";
import {
  submitAssign,
  submitCancel,
  submitChange,
  submitCreate,
  type SubmitOutcome,
} from "./operations";

type Handler = (
  service: Awaited<ReturnType<typeof requireStaff>>["reservations"],
  formData: FormData,
  freshKey: () => string,
) => Promise<SubmitOutcome>;

async function run(handler: Handler, formData: FormData): Promise<WorkspaceFormState> {
  const { actor, reservations } = await requireStaff();
  if (!authorize(actor, "reservations.manage")) {
    return {
      status: "error",
      tone: "denied",
      code: "permission_denied",
      message: "No tiene permiso para modificar reservas en este hotel.",
      idempotencyKey: String(formData.get("idempotencyKey") ?? ""),
    };
  }
  const outcome = await handler(reservations, formData, () => crypto.randomUUID());
  if (outcome.kind === "redirect") redirect(outcome.href as Route);
  return outcome.state;
}

export async function createReservationAction(_previous: WorkspaceFormState, formData: FormData) {
  return run(submitCreate, formData);
}

export async function changeReservationAction(_previous: WorkspaceFormState, formData: FormData) {
  return run(submitChange, formData);
}

export async function cancelReservationAction(_previous: WorkspaceFormState, formData: FormData) {
  return run(submitCancel, formData);
}

export async function assignReservationAction(_previous: WorkspaceFormState, formData: FormData) {
  return run(submitAssign, formData);
}

/** Quotes are previews; the reservation transaction repeats all price checks at submission. */
export async function quoteReservationItem(input: {
  ratePlanId: string;
  roomTypeId: string;
  arrival: string;
  departure: string;
  adults: string;
  children: string;
}) {
  const { service } = await getRateContext();
  if (service.mode !== "database") {
    return {
      status: "provider_pending" as const,
      code: "rates_not_persisted",
      message: "Las tarifas persistentes no están disponibles; no se puede aceptar este precio.",
    };
  }
  return service.quote(input);
}
