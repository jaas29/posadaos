// Structured outputs requested from the model. Kept flat and constraint-free so the same zod
// schema works with the provider's structured-output format; lengths are checked afterwards.
import { z } from "zod";

export const replyOutputSchema = z.object({
  reply: z
    .string()
    .describe("Borrador de respuesta al huésped, listo para que el personal lo edite."),
  language: z.enum(["es", "en"]).describe("Idioma del borrador."),
  used_fact_ids: z
    .array(z.string())
    .describe("IDs de los datos usados, copiados de los bloques de datos."),
  unknowns: z
    .array(z.string())
    .describe("Temas que el huésped preguntó y que los datos no confirman (en español)."),
});
export type ReplyOutput = z.infer<typeof replyOutputSchema>;

export const summaryOutputSchema = z.object({
  summary: z.string().describe("Resumen breve en español para recepción."),
  highlights: z.array(z.string()).describe("Puntos de atención, en español."),
  used_fact_ids: z.array(z.string()),
  unknowns: z.array(z.string()).describe("Datos desconocidos que el personal debe verificar."),
});
export type SummaryOutput = z.infer<typeof summaryOutputSchema>;

export const answerOutputSchema = z.object({
  answer: z.string().describe("Respuesta en español para el personal del hotel."),
  used_fact_ids: z.array(z.string()),
  unknowns: z.array(z.string()),
});
export type AnswerOutput = z.infer<typeof answerOutputSchema>;

export const MAX_SUGGESTION_LENGTH = 6000;
export const MAX_QUESTION_LENGTH = 1000;
