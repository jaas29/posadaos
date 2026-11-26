// Input rules for finance operations. The database repeats every check (finance_mutate,
// finance_reconcile_import); these exist for early Spanish feedback and exact conversion.
import { z } from "zod";
import type { FailedResult } from "@/contracts/result";

const MAX_ENTRY = 9223372036854775807n;
const MINOR_TEXT = /^-?(0|[1-9]\d*)$/;

/** Symmetric int64 range allows the exact inverse of every new ledger entry. */
export const minorAmountSchema = z
  .string("Use un monto entero en texto.")
  .max(20, "El monto supera el límite permitido.")
  .regex(MINOR_TEXT, "Ingrese unidades menores enteras, sin decimales ni separadores.")
  .refine((value) => {
    try {
      const amount = BigInt(value);
      return amount >= -MAX_ENTRY && amount <= MAX_ENTRY;
    } catch {
      return false;
    }
  }, "El monto supera el límite de un movimiento.")
  .transform((value) => BigInt(value).toString());
export const currencySchema = z
  .string("Indique la moneda.")
  .regex(/^[A-Z]{3}$/, "Indique una moneda de tres letras en mayúsculas.");
export const reasonSchema = z
  .string("Indique el motivo.")
  .trim()
  .min(1, "Indique el motivo.")
  .max(1000, "El motivo no puede superar 1000 caracteres.");
export const keySchema = z
  .string()
  .min(8, "Recargue el formulario para obtener un identificador válido.")
  .max(200);
export const descriptionSchema = z
  .string("Describa el movimiento.")
  .trim()
  .min(1, "Describa el movimiento.")
  .max(300, "La descripción no puede superar 300 caracteres.");
const id = (message: string) => z.uuid(message);

export const POSTABLE_KINDS = ["charge", "tax", "payment", "refund", "adjustment"] as const;
export type PostableKind = (typeof POSTABLE_KINDS)[number];
export const PAYMENT_METHODS = ["cash", "bank", "external"] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];
export type AdjustmentDirection = "increase" | "decrease";

/**
 * Converts what staff type ("125", "125.5", "125,50") into exact integer minor units for a
 * currency with `scale` decimals. Never uses floating point; rejects signs, thousands
 * separators, exponents and more decimals than the currency allows.
 */
export function parseMajorAmount(
  text: string,
  scale: number,
): { ok: true; minor: string } | { ok: false; message: string } {
  const value = text.trim();
  const match = /^(\d{1,19})(?:[.,](\d+))?$/.exec(value);
  if (!match) {
    return {
      ok: false,
      message:
        "Ingrese un monto positivo con números y, si aplica, un separador decimal (por ejemplo 125,50).",
    };
  }
  const whole = match[1]!;
  const fraction = match[2] ?? "";
  if (fraction.length > scale) {
    return {
      ok: false,
      message:
        scale === 0
          ? "Esta moneda no usa decimales."
          : `Esta moneda admite como máximo ${scale} decimales.`,
    };
  }
  const minor = BigInt(whole) * 10n ** BigInt(scale) + BigInt(fraction.padEnd(scale, "0") || "0");
  if (minor === 0n) return { ok: false, message: "El monto debe ser mayor que cero." };
  if (minor > MAX_ENTRY) {
    return { ok: false, message: "El monto supera el límite de un movimiento." };
  }
  return { ok: true, minor: minor.toString() };
}

/**
 * Signed variant for confirmed opening balances: allows a leading minus (credit) and an
 * exact zero, otherwise identical exact conversion.
 */
export function parseSignedMajorAmount(
  text: string,
  scale: number,
): { ok: true; minor: string } | { ok: false; message: string } {
  const value = text.trim().replace(/^\u2212/, "-");
  const negative = value.startsWith("-");
  const body = negative ? value.slice(1) : value;
  if (/^0+(?:[.,]0+)?$/.test(body)) return { ok: true, minor: "0" };
  const parsed = parseMajorAmount(body, scale);
  if (!parsed.ok) return parsed;
  return { ok: true, minor: negative ? `-${parsed.minor}` : parsed.minor };
}

/**
 * Applies the approved sign convention to a positive magnitude: charge/tax/refund increase
 * the balance owed, payments decrease it, adjustments follow the explicit direction.
 */
export function signedAmount(
  kind: PostableKind,
  magnitudeMinor: string,
  direction?: AdjustmentDirection,
): string {
  const magnitude = BigInt(magnitudeMinor);
  if (magnitude <= 0n) throw new RangeError("La magnitud debe ser positiva.");
  if (kind === "payment") return (-magnitude).toString();
  if (kind === "adjustment") {
    if (direction !== "increase" && direction !== "decrease") {
      throw new RangeError("Un ajuste necesita una dirección explícita.");
    }
    return (direction === "decrease" ? -magnitude : magnitude).toString();
  }
  return magnitude.toString();
}

const positiveMinor = minorAmountSchema.refine(
  (v) => BigInt(v) > 0n,
  "El monto debe ser mayor que cero.",
);

const optionalReference = z
  .string()
  .trim()
  .max(200, "La referencia no puede superar 200 caracteres.")
  .optional()
  .transform((v) => (v ? v : undefined));

export const openFolioSchema = z.object({
  idempotencyKey: keySchema,
  reservationId: id("La reserva no es válida."),
  currency: currencySchema,
});
export type OpenFolioInput = z.input<typeof openFolioSchema>;

export const postEntrySchema = z
  .object({
    idempotencyKey: keySchema,
    folioId: id("El folio no es válido."),
    kind: z.enum(POSTABLE_KINDS, { message: "Seleccione el tipo de movimiento." }),
    /** Positive magnitude; the sign follows the kind (and direction for adjustments). */
    amountMinor: positiveMinor,
    currency: currencySchema,
    description: descriptionSchema,
    reason: reasonSchema,
    direction: z.enum(["increase", "decrease"]).optional(),
    paymentMethod: z.enum(PAYMENT_METHODS, { message: "Seleccione el medio de pago." }).optional(),
    isDeposit: z.boolean().optional(),
    sourceReference: optionalReference,
  })
  .superRefine((v, ctx) => {
    const isMoneyMovement = v.kind === "payment" || v.kind === "refund";
    if (isMoneyMovement && !v.paymentMethod) {
      ctx.addIssue({
        code: "custom",
        path: ["paymentMethod"],
        message: "Seleccione el medio de pago (efectivo, transferencia o externo).",
      });
    }
    if (!isMoneyMovement && v.paymentMethod) {
      ctx.addIssue({
        code: "custom",
        path: ["paymentMethod"],
        message: "Solo los pagos y reembolsos tienen medio de pago.",
      });
    }
    if (v.paymentMethod === "external" && !v.sourceReference) {
      ctx.addIssue({
        code: "custom",
        path: ["sourceReference"],
        message: "Un pago o reembolso externo necesita la referencia del comprobante.",
      });
    }
    if (v.isDeposit && v.kind !== "payment") {
      ctx.addIssue({
        code: "custom",
        path: ["isDeposit"],
        message: "Solo un pago puede marcarse como depósito.",
      });
    }
    if (v.kind === "adjustment" && !v.direction) {
      ctx.addIssue({
        code: "custom",
        path: ["direction"],
        message: "Indique si el ajuste aumenta o disminuye el saldo.",
      });
    }
  });
export type PostEntryInput = z.input<typeof postEntrySchema>;

export const reverseEntrySchema = z.object({
  idempotencyKey: keySchema,
  folioId: id("El folio no es válido."),
  entryId: id("El movimiento no es válido."),
  reason: reasonSchema,
});
export type ReverseEntryInput = z.input<typeof reverseEntrySchema>;

const optionalMinor = z
  .union([minorAmountSchema, z.null()])
  .optional()
  .transform((v) => v ?? null);

/** Imported summary evidence (P16 caller). Recording it never creates ledger entries. */
export const importSummarySchema = z.object({
  idempotencyKey: keySchema,
  reservationId: id("La reserva no es válida."),
  currency: z
    .union([currencySchema, z.null()])
    .optional()
    .transform((v) => v ?? null),
  source: z.string().trim().min(1, "Indique la fuente.").max(100),
  sourceReference: z.string().trim().min(1, "Indique la referencia de origen.").max(200),
  sourceStatus: z.string().trim().min(1, "Indique el estado de origen.").max(100),
  totalMinor: optionalMinor,
  paidMinor: optionalMinor,
  reportedBalanceMinor: optionalMinor,
});
export type ImportSummaryInput = z.input<typeof importSummarySchema>;

export const reconcileSchema = z.object({
  summaryId: id("El resumen importado no es válido."),
  confirmedCurrency: currencySchema,
  openingAmountMinor: minorAmountSchema,
  reason: reasonSchema,
  idempotencyKey: keySchema,
  confirmReportedBalance: z.literal(true, {
    message: "Confirme que el saldo coincide con el saldo reportado por la fuente.",
  }),
});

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
