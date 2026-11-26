import { z } from "zod";
import { isLocalDate, type LocalDate } from "@/contracts/dates";
import { RESERVATION_STATUSES, stayItemInputSchema } from "@/contracts/reservations";
import type { FailedResult } from "@/contracts/result";

const date = z
  .string()
  .refine(isLocalDate, "Ingrese una fecha válida (AAAA-MM-DD).")
  .transform((value) => value as LocalDate);
export const mutationSchema = z.object({
  reservationId: z.uuid("La reserva no es válida."),
  expectedRevision: z.number().int().min(1, "La revisión de la reserva no es válida."),
  idempotencyKey: z.string().min(8).max(200),
  reason: z.string().trim().min(1, "Indique el motivo del cambio.").max(1000),
});
export const changeSchema = mutationSchema.extend({
  items: z
    .array(stayItemInputSchema.safeExtend({ id: z.uuid().optional() }))
    .min(1)
    .max(10),
  notes: z.string().max(4000, "Las notas no pueden superar 4000 caracteres.").optional(),
});
export const assignSchema = mutationSchema.extend({
  stayItemId: z.uuid("La estadía no es válida."),
  segments: z
    .array(z.object({ roomId: z.uuid().nullable(), arrival: date, departure: date }))
    .min(1)
    .max(90),
});
export const searchSchema = z
  .object({
    query: z.string().trim().max(200),
    status: z.enum(RESERVATION_STATUSES).optional(),
    from: date.optional(),
    to: date.optional(),
    limit: z.number().int().min(1).max(100).default(25),
  })
  .refine(
    (value) =>
      (!value.from && !value.to) ||
      (value.from !== undefined && value.to !== undefined && value.to > value.from),
    { message: "Indique un rango válido de llegada y salida." },
  );
export const blockSchema = z.discriminatedUnion("blocked", [
  z
    .object({
      blocked: z.literal(true),
      roomId: z.uuid(),
      arrival: date,
      departure: date,
      idempotencyKey: z.string().min(8).max(200),
      reason: z.string().trim().min(1, "Indique el motivo del bloqueo.").max(1000),
    })
    .refine((v) => v.departure > v.arrival, "La salida debe ser posterior a la llegada."),
  z.object({
    blocked: z.literal(false),
    blockId: z.uuid(),
    idempotencyKey: z.string().min(8).max(200),
    reason: z.string().trim().min(1, "Indique el motivo de la liberación.").max(1000),
  }),
]);
export const inventoryBlockReadSchema = z
  .object({ from: date, to: date, roomId: z.uuid().optional() })
  .refine((value) => value.to > value.from, {
    message: "Indique un rango válido de fechas.",
  });
export type InventoryBlockInput = z.input<typeof blockSchema>;
export function invalidInput(error: z.ZodError): FailedResult {
  const issue = error.issues[0]!;
  return {
    status: "validation",
    code: "invalid_input",
    message:
      issue.message.startsWith("Invalid") || issue.message.startsWith("Too")
        ? "Revise los datos ingresados y los límites permitidos."
        : issue.message,
    field: issue.path.join("."),
  };
}
