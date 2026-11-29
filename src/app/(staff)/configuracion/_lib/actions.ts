"use server";

import type { Route } from "next";
import { redirect } from "next/navigation";
import type { Permission } from "@/contracts/access";
import type { OperationResult } from "@/contracts/result";
import { emailSenderAllowed, GMAIL_FROM_MISMATCH, readEmailConfig } from "@/modules/email/config";
import { createProperty } from "@/modules/property";
import { setPreferredProperty } from "@/platform/current-property";
import { configFailure, deniedState, type ConfigFormState } from "./form-state";
import { requireConfigStaff } from "./services";

const values = (formData: FormData) =>
  Object.fromEntries(
    [...formData.entries()].filter(([k]) => !k.startsWith("$")).map(([k, v]) => [k, String(v)]),
  ) as Record<string, string>;

const DENIED: Partial<Record<Permission, string>> = {
  "property.configure": "Solo un propietario/a puede cambiar la configuración de la propiedad.",
  "memberships.manage": "Solo un propietario/a puede dar o revocar accesos del personal.",
  "integrations.manage": "Solo un propietario/a puede configurar las cuentas de canal.",
};

async function staff(permission: Permission, v: Record<string, string>) {
  const ctx = await requireConfigStaff();
  if (!ctx.can(permission)) {
    return { denied: deniedState(v, DENIED[permission] ?? "No tiene permiso para esta acción.") };
  }
  return { ctx };
}

/** Without the stored values a password must never travel back to the browser. */
const withoutSecrets = (v: Record<string, string>) => {
  const rest = { ...v };
  delete rest.password;
  return rest;
};

function finish(
  result: OperationResult<unknown>,
  v: Record<string, string>,
  target: string,
): ConfigFormState {
  if (result.status !== "ok") return configFailure(result, withoutSecrets(v));
  redirect(target as Route);
}

const checked = (v: Record<string, string>, name: string) => v[name] === "on" || v[name] === "true";

export async function updateProfileAction(
  _prev: ConfigFormState,
  formData: FormData,
): Promise<ConfigFormState> {
  const v = values(formData);
  const { ctx, denied } = await staff("property.configure", v);
  if (!ctx) return denied;
  const result = await ctx.config.updateProfile({
    name: v.name ?? "",
    timezone: v.timezone ?? "",
    defaultCurrency: (v.defaultCurrency ?? "").toUpperCase(),
    checkInTime: v.checkInTime ?? "",
    checkOutTime: v.checkOutTime ?? "",
  });
  return finish(result, v, "/configuracion?resultado=perfil");
}

export async function setCurrencyAction(
  _prev: ConfigFormState,
  formData: FormData,
): Promise<ConfigFormState> {
  const v = values(formData);
  const { ctx, denied } = await staff("property.configure", v);
  if (!ctx) return denied;
  const result = await ctx.config.setCurrency({ currency: v.currency ?? "", scale: v.scale ?? "" });
  return finish(result, v, "/configuracion?resultado=moneda");
}

export async function removeCurrencyAction(
  _prev: ConfigFormState,
  formData: FormData,
): Promise<ConfigFormState> {
  const v = values(formData);
  const { ctx, denied } = await staff("property.configure", v);
  if (!ctx) return denied;
  const result = await ctx.config.removeCurrency(v.currency ?? "");
  return finish(result, v, "/configuracion?resultado=moneda-quitada");
}

export async function saveRoomTypeAction(
  _prev: ConfigFormState,
  formData: FormData,
): Promise<ConfigFormState> {
  const v = values(formData);
  const { ctx, denied } = await staff("property.configure", v);
  if (!ctx) return denied;
  const result = await ctx.config.saveRoomType({
    id: v.id || undefined,
    code: v.code ?? "",
    name: v.name ?? "",
    maxOccupancy: v.maxOccupancy ?? "",
    sortOrder: v.sortOrder || 0,
    active: v.id ? checked(v, "active") : true,
  });
  return finish(result, v, "/configuracion/habitaciones?resultado=tipo");
}

export async function saveRoomAction(
  _prev: ConfigFormState,
  formData: FormData,
): Promise<ConfigFormState> {
  const v = values(formData);
  const { ctx, denied } = await staff("property.configure", v);
  if (!ctx) return denied;
  const result = await ctx.config.saveRoom({
    id: v.id || undefined,
    roomTypeId: v.roomTypeId ?? "",
    code: v.code ?? "",
    name: v.name ?? "",
    sortOrder: v.sortOrder || 0,
    active: v.id ? checked(v, "active") : true,
  });
  return finish(result, v, "/configuracion/habitaciones?resultado=habitacion");
}

export async function saveFactAction(
  _prev: ConfigFormState,
  formData: FormData,
): Promise<ConfigFormState> {
  const v = values(formData);
  const { ctx, denied } = await staff("property.configure", v);
  if (!ctx) return denied;
  const existing = await ctx.config.listHotelFacts();
  const result = await ctx.config.saveHotelFact(
    {
      key: v.key || undefined,
      topic: (v.topic ?? "") as never,
      label: v.label ?? "",
      es: v.es ?? "",
      en: v.en || undefined,
    },
    new Set((existing ?? []).map((f) => f.key)),
  );
  return finish(result, v, "/configuracion/asistente?resultado=dato");
}

export async function removeFactAction(
  _prev: ConfigFormState,
  formData: FormData,
): Promise<ConfigFormState> {
  const v = values(formData);
  const { ctx, denied } = await staff("property.configure", v);
  if (!ctx) return denied;
  const result = await ctx.config.removeHotelFact(v.key ?? "");
  return finish(result, v, "/configuracion/asistente?resultado=dato-quitado");
}

export async function saveChannelAccountAction(
  _prev: ConfigFormState,
  formData: FormData,
): Promise<ConfigFormState> {
  const v = values(formData);
  const { ctx, denied } = await staff("integrations.manage", v);
  if (!ctx) return denied;
  const enabled = v.id ? checked(v, "enabled") : true;
  const isEmail = v.channel === "email";
  if (isEmail && ctx.actor.role !== "owner") return deniedState(v, DENIED["integrations.manage"]!);

  const email = readEmailConfig();
  if (
    isEmail &&
    enabled &&
    email.state === "configured" &&
    v.provider?.trim().toLowerCase() === "email" &&
    v.accountRef?.trim() === email.accountRef &&
    v.address?.trim() &&
    !emailSenderAllowed(email.smtp, v.address)
  ) {
    return configFailure(
      {
        status: "validation",
        code: "gmail_from_mismatch",
        message: GMAIL_FROM_MISMATCH,
        field: "address",
      },
      v,
    );
  }
  const result = await ctx.config.saveChannelAccount({
    id: v.id || undefined,
    channel: (v.channel ?? "") as never,
    provider: v.provider ?? "",
    accountRef: v.accountRef ?? "",
    address: v.address || undefined,
    senderName: isEmail ? v.senderName : undefined,
    enabled,
  });
  return finish(result, v, "/configuracion/canales?resultado=cuenta");
}

export async function provisionStaffAction(
  _prev: ConfigFormState,
  formData: FormData,
): Promise<ConfigFormState> {
  const v = values(formData);
  const { ctx, denied } = await staff("memberships.manage", withoutSecrets(v));
  if (!ctx) return denied;
  const result = await ctx.config.provisionStaff({
    email: v.email ?? "",
    role: (v.role ?? "") as never,
    displayName: v.displayName ?? "",
    password: v.password || undefined,
  });
  if (result.status !== "ok") return configFailure(result, withoutSecrets(v));
  redirect(
    `/configuracion/personal?resultado=${result.data.loginCreated ? "creado" : "vinculado"}` as Route,
  );
}

export async function setStaffActiveAction(
  _prev: ConfigFormState,
  formData: FormData,
): Promise<ConfigFormState> {
  const v = values(formData);
  const { ctx, denied } = await staff("memberships.manage", v);
  if (!ctx) return denied;
  const activate = v.active === "true";
  const result = activate
    ? await ctx.config.reactivateStaff(v.membershipId ?? "")
    : await ctx.config.deactivateStaff(v.membershipId ?? "");
  return finish(
    result,
    v,
    `/configuracion/personal?resultado=${activate ? "reactivado" : "revocado"}`,
  );
}

export async function createPropertyAction(
  _prev: ConfigFormState,
  formData: FormData,
): Promise<ConfigFormState> {
  const v = values(formData);
  const { ctx, denied } = await staff("property.configure", v);
  if (!ctx) return denied;
  const result = await createProperty(ctx.client, {
    slug: v.slug ?? "",
    name: v.name ?? "",
    timezone: v.timezone ?? "",
    defaultCurrency: (v.defaultCurrency ?? "").toUpperCase(),
    scale: v.scale ?? "",
    checkInTime: v.checkInTime ?? "",
    checkOutTime: v.checkOutTime ?? "",
    ownerDisplayName: v.ownerDisplayName ?? "",
    isFixture: checked(v, "isFixture"),
  });
  if (result.status !== "ok") return configFailure(result, v);
  await setPreferredProperty(result.data.propertyId);
  redirect("/configuracion?resultado=propiedad-creada" as Route);
}

/** Switches the property the staff screens act in (only among active memberships). */
export async function switchPropertyAction(formData: FormData): Promise<void> {
  const propertyId = String(formData.get("propertyId") ?? "");
  await setPreferredProperty(propertyId);
  redirect("/calendario" as Route);
}
