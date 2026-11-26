// Input rules for experience forms; experiences_mutate/experiences_configure repeat every check.
import { z } from "zod";
import { isLocalDate, type LocalDate } from "@/contracts/dates";
import type { FailedResult } from "@/contracts/result";

const key = z
  .string()
  .min(8, "Recargue el formulario para obtener un identificador válido.")
  .max(200);
const localDate = z
  .string("Indique la fecha.")
  .refine(isLocalDate, "Ingrese una fecha válida (AAAA-MM-DD).")
  .transform((v) => v as LocalDate);
const clock = z
  .string("Indique la hora.")
  .regex(/^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/, "Ingrese una hora válida (HH:MM).")
  .transform((v) => v.slice(0, 5));
const optionalClock = z
  .union([clock, z.literal("")])
  .optional()
  .transform((v) => (v ? v : undefined));
const optionalText = (max: number, message: string) =>
  z
    .string()
    .trim()
    .max(max, message)
    .optional()
    .transform((v) => (v ? v : undefined));
const optionalId = z
  .union([z.uuid("Seleccione un valor válido."), z.literal("")])
  .optional()
  .transform((v) => (v ? v : undefined));
const pax = z.coerce
  .number("Indique la cantidad de personas.")
  .int("La cantidad de personas debe ser un número entero.")
  .min(1, "Debe haber al menos una persona.")
  .max(50, "Como máximo 50 personas por solicitud.");
const reason = z
  .string("Indique el motivo.")
  .trim()
  .min(1, "Indique el motivo.")
  .max(1000, "El motivo no puede superar 1000 caracteres.");
const revision = z.coerce.number().int().min(1, "La revisión no es válida. Recargue la página.");

const scheduleFields = {
  guestId: optionalId,
  serviceDate: localDate,
  startTime: clock,
  pax,
  pickupLocation: optionalText(300, "El lugar de recogida no puede superar 300 caracteres."),
  pickupTime: optionalClock,
  flightNumber: optionalText(20, "El número de vuelo no puede superar 20 caracteres."),
  notes: optionalText(2000, "Las notas no pueden superar 2000 caracteres."),
};

export const requestSchema = z.object({
  idempotencyKey: key,
  reservationId: z.uuid("Seleccione una reserva válida."),
  itemId: z.uuid("Seleccione un tour o traslado del catálogo."),
  ...scheduleFields,
});
export type RequestExperienceInput = z.input<typeof requestSchema>;

export const changeSchema = z.object({
  idempotencyKey: key,
  bookingId: z.uuid("La solicitud no es válida."),
  expectedRevision: revision,
  ...scheduleFields,
});
export type ChangeExperienceInput = z.input<typeof changeSchema>;

export const confirmSchema = z.object({
  idempotencyKey: key,
  bookingId: z.uuid("La solicitud no es válida."),
  expectedRevision: revision,
  supplierReference: z
    .string("Indique la referencia del proveedor.")
    .trim()
    .min(1, "Indique la referencia de confirmación del proveedor.")
    .max(200, "La referencia no puede superar 200 caracteres."),
});
export type ConfirmExperienceInput = z.input<typeof confirmSchema>;

export const closeSchema = z.object({
  idempotencyKey: key,
  bookingId: z.uuid("La solicitud no es válida."),
  expectedRevision: revision,
  reason,
});
export type CloseExperienceInput = z.input<typeof closeSchema>;

export const reverseSchema = z.object({
  idempotencyKey: key,
  bookingId: z.uuid("La solicitud no es válida."),
  reason,
});
export type ReverseChargeInput = z.input<typeof reverseSchema>;

export const supplierSchema = z.object({
  idempotencyKey: key,
  name: z
    .string("Indique el nombre del proveedor.")
    .trim()
    .min(1, "Indique el nombre del proveedor.")
    .max(200, "El nombre no puede superar 200 caracteres."),
  phone: optionalText(40, "El teléfono no puede superar 40 caracteres."),
  email: z
    .union([z.email("Ingrese un correo válido."), z.literal("")])
    .optional()
    .transform((v) => (v ? v : undefined)),
  notes: optionalText(2000, "Las notas no pueden superar 2000 caracteres."),
});
export type SupplierInput = z.input<typeof supplierSchema>;

const positiveMinor = z
  .string("Indique el precio.")
  .regex(/^[1-9]\d{0,14}$/, "Ingrese un precio mayor que cero.");
const optionalMinor = z
  .union([z.string().regex(/^(0|[1-9]\d{0,14})$/, "Ingrese un costo válido."), z.literal("")])
  .optional()
  .transform((v) => (v ? v : undefined));

export const itemSchema = z.object({
  idempotencyKey: key,
  supplierId: z.uuid("Seleccione un proveedor."),
  kind: z.enum(["tour", "transport"], { message: "Seleccione tour o transporte." }),
  name: z
    .string("Indique el nombre.")
    .trim()
    .min(1, "Indique el nombre.")
    .max(200, "El nombre no puede superar 200 caracteres."),
  description: optionalText(2000, "La descripción no puede superar 2000 caracteres."),
  priceMinor: positiveMinor,
  currency: z.string().regex(/^[A-Z]{3}$/, "Seleccione la moneda."),
  pricingUnit: z.enum(["per_person", "per_booking"], {
    message: "Indique si el precio es por persona o por servicio.",
  }),
  supplierCostMinor: optionalMinor,
  capacity: z.coerce
    .number("Indique la capacidad.")
    .int("La capacidad debe ser un número entero.")
    .min(1, "La capacidad debe ser al menos 1.")
    .max(500, "La capacidad no puede superar 500."),
  durationMinutes: z
    .union([z.coerce.number().int().min(1).max(1440), z.literal("")])
    .optional()
    .transform((v) => (v === "" || v === undefined ? undefined : v)),
  defaultPickup: optionalText(300, "El lugar de recogida no puede superar 300 caracteres."),
  pickupNotes: optionalText(1000, "Las indicaciones no pueden superar 1000 caracteres."),
  chargePolicy: z.enum(["on_confirmation", "manual"], {
    message: "Seleccione cuándo se carga al folio.",
  }),
});
export type ItemInput = z.input<typeof itemSchema>;

export const updateItemSchema = itemSchema.extend({
  itemId: z.uuid("El servicio no es válido."),
  expectedRevision: revision,
  active: z.boolean(),
});
export type UpdateItemInput = z.input<typeof updateItemSchema>;

export function invalid(error: z.ZodError): FailedResult {
  const issue = error.issues[0]!;
  return {
    status: "validation",
    code: "invalid_input",
    message:
      issue.message.startsWith("Invalid") || issue.message.startsWith("Too")
        ? "Revise los datos ingresados."
        : issue.message,
    field: issue.path.join("."),
  };
}
