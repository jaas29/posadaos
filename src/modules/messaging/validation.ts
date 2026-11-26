// Input rules for messaging forms; the database repeats every check.
import { z } from "zod";
import type { FailedResult } from "@/contracts/result";
import { CHANNELS } from "./channels";

export const MAX_DRAFT_LENGTH = 10_000;
export const MAX_SUBJECT_LENGTH = 200;

const key = z.string().min(8, "La solicitud no tiene un identificador válido.").max(200);
const revision = z.number().int().min(1, "La revisión no es válida.");
const optionalId = z
  .union([z.uuid("Seleccione un valor válido."), z.literal("")])
  .optional()
  .transform((v) => (v ? v : undefined));

export const createThreadSchema = z.object({
  idempotencyKey: key,
  channel: z.enum(CHANNELS, { message: "Seleccione un canal." }),
  guestId: z.uuid("Seleccione un huésped."),
  reservationId: optionalId,
  subject: z
    .string()
    .trim()
    .max(MAX_SUBJECT_LENGTH, `El asunto no puede superar ${MAX_SUBJECT_LENGTH} caracteres.`)
    .optional()
    .transform((v) => (v ? v : undefined)),
});
export type CreateThreadInput = z.input<typeof createThreadSchema>;

export const linkThreadSchema = z
  .object({
    idempotencyKey: key,
    threadId: z.uuid("La conversación no es válida."),
    expectedRevision: revision,
    guestId: optionalId,
    reservationId: optionalId,
  })
  .refine((v) => !v.reservationId || v.guestId, {
    message: "Para vincular una estadía, primero vincule al huésped.",
    path: ["guestId"],
  });
export type LinkThreadInput = z.input<typeof linkThreadSchema>;

const draftBody = z
  .string()
  .trim()
  .min(1, "Escriba el texto del borrador.")
  .max(MAX_DRAFT_LENGTH, `El borrador no puede superar ${MAX_DRAFT_LENGTH} caracteres.`);

export const saveDraftSchema = z
  .object({
    idempotencyKey: key,
    threadId: z.uuid("La conversación no es válida."),
    body: draftBody,
    draftId: optionalId,
    expectedRevision: revision.optional(),
  })
  .refine((v) => !v.draftId || v.expectedRevision !== undefined, {
    message: "La revisión del borrador no es válida. Recargue la página.",
    path: ["expectedRevision"],
  });
export type SaveDraftInput = z.input<typeof saveDraftSchema>;

export const draftActionSchema = z.object({
  idempotencyKey: key,
  draftId: z.uuid("El borrador no es válido."),
  expectedRevision: revision,
});
export type DraftActionInput = z.input<typeof draftActionSchema>;

/** P12: optional approved WhatsApp template for a send outside the customer-service window. */
export const whatsappTemplateSchema = z.object({
  templateId: z.uuid("La plantilla no es válida."),
  params: z
    .array(z.string().trim().min(1, "Complete todos los parámetros de la plantilla.").max(1000))
    .max(10),
});
export const sendActionSchema = draftActionSchema.extend({
  template: whatsappTemplateSchema.optional(),
});
export type SendActionInput = z.input<typeof sendActionSchema>;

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
