"use server";

import type { Route } from "next";
import { redirect } from "next/navigation";
import type { Permission } from "@/contracts/access";
import { authorize } from "@/modules/access";
import { parseMajorAmount } from "@/modules/finance";
import { deniedState, expFailure, type ExpFormState } from "./form-state";
import { requireExperienceStaff } from "./services";

const values = (formData: FormData) =>
  Object.fromEntries([...formData.entries()].map(([k, v]) => [k, String(v)])) as Record<
    string,
    string
  >;

const DENIED: Partial<Record<Permission, string>> = {
  "operations.manage": "Su rol no puede gestionar tours ni traslados en este hotel.",
  "property.configure": "Solo un propietario/a puede configurar el catálogo de experiencias.",
  "finance.post": "Su rol no puede registrar cargos en el folio.",
};

/** UI-level check for early Spanish feedback; the database enforces the same permission. */
async function staff(permission: Permission, v: Record<string, string>) {
  const ctx = await requireExperienceStaff();
  if (!authorize(ctx.actor, permission)) {
    return {
      denied: deniedState(v, DENIED[permission] ?? "No tiene permiso para esta operación."),
    };
  }
  return { ctx };
}

const schedule = (v: Record<string, string>) => ({
  guestId: v.guestId,
  serviceDate: v.serviceDate ?? "",
  startTime: v.startTime ?? "",
  pax: v.pax as unknown as number,
  pickupLocation: v.pickupLocation,
  pickupTime: v.pickupTime,
  flightNumber: v.flightNumber,
  notes: v.notes,
});

export async function requestAction(
  _prev: ExpFormState,
  formData: FormData,
): Promise<ExpFormState> {
  const v = values(formData);
  const { ctx, denied } = await staff("operations.manage", v);
  if (!ctx) return denied;
  const result = await ctx.experiences.request({
    idempotencyKey: v.idempotencyKey ?? "",
    reservationId: v.reservationId ?? "",
    itemId: v.itemId ?? "",
    ...schedule(v),
  });
  if (result.status !== "ok") return expFailure(result, v);
  redirect(
    `/experiencias/${result.data.bookingId}?resultado=${result.data.replayed ? "repetida" : "solicitada"}` as Route,
  );
}

export async function changeAction(_prev: ExpFormState, formData: FormData): Promise<ExpFormState> {
  const v = values(formData);
  const { ctx, denied } = await staff("operations.manage", v);
  if (!ctx) return denied;
  const result = await ctx.experiences.change({
    idempotencyKey: v.idempotencyKey ?? "",
    bookingId: v.bookingId ?? "",
    expectedRevision: Number(v.expectedRevision),
    ...schedule(v),
  });
  if (result.status !== "ok") return expFailure(result, v);
  redirect(
    `/experiencias/${result.data.bookingId}?resultado=${result.data.replayed ? "repetida" : "modificada"}` as Route,
  );
}

export async function confirmAction(
  _prev: ExpFormState,
  formData: FormData,
): Promise<ExpFormState> {
  const v = values(formData);
  const { ctx, denied } = await staff("operations.manage", v);
  if (!ctx) return denied;
  const result = await ctx.experiences.confirm({
    idempotencyKey: v.idempotencyKey ?? "",
    bookingId: v.bookingId ?? "",
    expectedRevision: Number(v.expectedRevision),
    supplierReference: v.supplierReference ?? "",
  });
  if (result.status !== "ok") return expFailure(result, v);
  const charge = result.data.charge;
  const cargo =
    charge.state === "posted"
      ? "registrado"
      : charge.state === "manual_policy"
        ? "manual"
        : `fallo&detalle=${encodeURIComponent(charge.result.code)}`;
  redirect(`/experiencias/${result.data.bookingId}?resultado=confirmada&cargo=${cargo}` as Route);
}

async function closeAction(action: "decline" | "cancel", formData: FormData) {
  const v = values(formData);
  const { ctx, denied } = await staff("operations.manage", v);
  if (!ctx) return denied;
  const input = {
    idempotencyKey: v.idempotencyKey ?? "",
    bookingId: v.bookingId ?? "",
    expectedRevision: Number(v.expectedRevision),
    reason: v.reason ?? "",
  };
  const result =
    action === "decline"
      ? await ctx.experiences.decline(input)
      : await ctx.experiences.cancel(input);
  if (result.status !== "ok") return expFailure(result, v);
  redirect(
    `/experiencias/${result.data.bookingId}?resultado=${result.data.replayed ? "repetida" : action === "decline" ? "rechazada" : "cancelada"}` as Route,
  );
}

export async function declineAction(
  _prev: ExpFormState,
  formData: FormData,
): Promise<ExpFormState> {
  return closeAction("decline", formData);
}

export async function cancelAction(_prev: ExpFormState, formData: FormData): Promise<ExpFormState> {
  return closeAction("cancel", formData);
}

export async function postChargeAction(
  _prev: ExpFormState,
  formData: FormData,
): Promise<ExpFormState> {
  const v = values(formData);
  const { ctx, denied } = await staff("finance.post", v);
  if (!ctx) return denied;
  const result = await ctx.experiences.postCharge(v.bookingId ?? "");
  if (result.status !== "ok") return expFailure(result, v);
  redirect(`/experiencias/${v.bookingId}?resultado=cargo` as Route);
}

export async function reverseChargeAction(
  _prev: ExpFormState,
  formData: FormData,
): Promise<ExpFormState> {
  const v = values(formData);
  // No UI-level shortcut: the finance module decides (finance.reverse) and its Spanish
  // denial is shown as is.
  const ctx = await requireExperienceStaff();
  const result = await ctx.experiences.reverseCharge({
    idempotencyKey: v.idempotencyKey ?? "",
    bookingId: v.bookingId ?? "",
    reason: v.reason ?? "",
  });
  if (result.status !== "ok") return expFailure(result, v);
  redirect(`/experiencias/${v.bookingId}?resultado=revertido` as Route);
}

export async function createSupplierAction(
  _prev: ExpFormState,
  formData: FormData,
): Promise<ExpFormState> {
  const v = values(formData);
  const { ctx, denied } = await staff("property.configure", v);
  if (!ctx) return denied;
  const result = await ctx.experiences.createSupplier({
    idempotencyKey: v.idempotencyKey ?? "",
    name: v.name ?? "",
    phone: v.phone,
    email: v.email,
    notes: v.notes,
  });
  if (result.status !== "ok") return expFailure(result, v);
  redirect("/experiencias/catalogo?resultado=proveedor" as Route);
}

async function itemFields(
  ctx: Awaited<ReturnType<typeof requireExperienceStaff>>,
  v: Record<string, string>,
) {
  const currencies = await ctx.finance.listCurrencies();
  const currency = currencies?.find((c) => c.currency === v.currency);
  if (!currency) {
    return {
      error: expFailure(
        {
          status: "validation",
          code: "currency_not_configured",
          message: "Seleccione una moneda habilitada para este hotel.",
          field: "currency",
        },
        v,
      ),
    };
  }
  const price = parseMajorAmount(v.price ?? "", currency.scale);
  if (!price.ok) {
    return {
      error: expFailure(
        { status: "validation", code: "price_invalid", message: price.message, field: "price" },
        v,
      ),
    };
  }
  let cost: string | undefined;
  if (v.supplierCost?.trim()) {
    const parsed = /^0+([.,]0+)?$/.test(v.supplierCost.trim())
      ? ({ ok: true, minor: "0" } as const)
      : parseMajorAmount(v.supplierCost, currency.scale);
    if (!parsed.ok) {
      return {
        error: expFailure(
          {
            status: "validation",
            code: "cost_invalid",
            message: parsed.message,
            field: "supplierCost",
          },
          v,
        ),
      };
    }
    cost = parsed.minor;
  }
  return {
    fields: {
      supplierId: v.supplierId ?? "",
      kind: v.kind as "tour",
      name: v.name ?? "",
      description: v.description,
      priceMinor: price.minor,
      currency: currency.currency,
      pricingUnit: v.pricingUnit as "per_person",
      supplierCostMinor: cost,
      capacity: v.capacity as unknown as number,
      durationMinutes: (v.durationMinutes ?? "") as unknown as number,
      defaultPickup: v.defaultPickup,
      pickupNotes: v.pickupNotes,
      chargePolicy: v.chargePolicy as "manual",
    },
  };
}

export async function saveItemAction(
  _prev: ExpFormState,
  formData: FormData,
): Promise<ExpFormState> {
  const v = values(formData);
  const { ctx, denied } = await staff("property.configure", v);
  if (!ctx) return denied;
  const prepared = await itemFields(ctx, v);
  if (prepared.error) return prepared.error;
  const result = v.itemId
    ? await ctx.experiences.updateItem({
        ...prepared.fields,
        idempotencyKey: v.idempotencyKey ?? "",
        itemId: v.itemId,
        expectedRevision: Number(v.expectedRevision),
        active: v.active === "on" || v.active === "true",
      })
    : await ctx.experiences.createItem({
        ...prepared.fields,
        idempotencyKey: v.idempotencyKey ?? "",
      });
  if (result.status !== "ok") return expFailure(result, v);
  redirect(`/experiencias/catalogo?resultado=${v.itemId ? "actualizado" : "servicio"}` as Route);
}
