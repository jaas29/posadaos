// Input rules for operations forms; the database repeats every check.
import { z } from "zod";
import { isLocalDate, nightsBetween, type LocalDate } from "@/contracts/dates";
import type { FailedResult } from "@/contracts/result";

export const TASK_KINDS = ["cleaning", "maintenance"] as const;
export type TaskKind = (typeof TASK_KINDS)[number];
export const TASK_STATUSES = ["open", "in_progress", "done", "cancelled"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];

export const MAX_BLOCK_NIGHTS = 366;

const localDate = z
  .string()
  .refine(isLocalDate, "Ingrese una fecha válida (AAAA-MM-DD).")
  .transform((v) => v as LocalDate);
const key = z.string().min(8, "La solicitud no tiene un identificador válido.").max(200);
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

export const createTaskSchema = z
  .object({
    idempotencyKey: key,
    kind: z.enum(TASK_KINDS, { message: "Seleccione limpieza o mantenimiento." }),
    roomId: optionalId,
    title: z
      .string()
      .trim()
      .min(1, "Describa la tarea.")
      .max(200, "El título no puede superar 200 caracteres."),
    details: optionalText(4000, "El detalle no puede superar 4000 caracteres."),
    dueDate: z
      .union([localDate, z.literal("")])
      .optional()
      .transform((v) => (v ? v : undefined)),
    assigneeMembershipId: optionalId,
  })
  .refine((v) => v.kind !== "cleaning" || v.roomId, {
    message: "Una tarea de limpieza necesita una habitación.",
    path: ["roomId"],
  });
export type CreateTaskInput = z.input<typeof createTaskSchema>;

export const TASK_ACTIONS = ["assign", "start", "complete", "cancel", "reopen"] as const;
export type TaskAction = (typeof TASK_ACTIONS)[number];

export const taskActionSchema = z
  .object({
    action: z.enum(TASK_ACTIONS),
    taskId: z.uuid("La tarea no es válida."),
    expectedRevision: z.number().int().min(1, "La revisión de la tarea no es válida."),
    idempotencyKey: key,
    reason: optionalText(1000, "El motivo no puede superar 1000 caracteres."),
    assigneeMembershipId: z.union([z.uuid(), z.null()]).optional(),
  })
  .refine((v) => !["cancel", "reopen"].includes(v.action) || v.reason, {
    message: "Indique el motivo.",
    path: ["reason"],
  })
  .refine((v) => v.action !== "assign" || v.assigneeMembershipId !== undefined, {
    message: "Seleccione a quién asignar la tarea (o «Sin asignar»).",
    path: ["assigneeMembershipId"],
  });
export type TaskActionInput = z.input<typeof taskActionSchema>;

export const blockRangeSchema = z
  .object({
    idempotencyKey: key,
    roomId: z.uuid("Seleccione una habitación."),
    arrival: localDate,
    departure: localDate,
    reason: z
      .string()
      .trim()
      .min(1, "Indique el motivo del bloqueo.")
      .max(1000, "El motivo no puede superar 1000 caracteres."),
  })
  .refine((v) => v.departure > v.arrival, {
    message: "La fecha final debe ser posterior a la inicial.",
    path: ["departure"],
  })
  .refine(
    (v) => v.departure <= v.arrival || nightsBetween(v.arrival, v.departure) <= MAX_BLOCK_NIGHTS,
    {
      message: `El bloqueo no puede superar ${MAX_BLOCK_NIGHTS} noches.`,
      path: ["departure"],
    },
  );
export type BlockRangeInput = z.input<typeof blockRangeSchema>;

export const releaseBlockSchema = z.object({
  idempotencyKey: key,
  blockId: z.uuid("El bloqueo no es válido."),
  reason: z
    .string()
    .trim()
    .min(1, "Indique el motivo de la liberación.")
    .max(1000, "El motivo no puede superar 1000 caracteres."),
});

export const readinessSchema = z.object({
  idempotencyKey: key,
  roomId: z.uuid("Seleccione una habitación."),
  state: z.enum(["clean", "dirty"]),
  reason: z
    .string()
    .trim()
    .min(1, "Indique el motivo o la verificación realizada.")
    .max(1000, "El motivo no puede superar 1000 caracteres."),
  taskId: optionalId,
});
export type ReadinessInput = z.input<typeof readinessSchema>;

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
