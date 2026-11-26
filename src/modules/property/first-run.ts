import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { trustedChannelPool } from "@/platform/runtime-db";

const validationMessages = {
  display_name_invalid: "Ingrese un nombre de propietario de hasta 120 caracteres.",
  email_invalid: "Ingrese un correo electrónico válido.",
  email_taken: "Ya existe una cuenta con ese correo. Use otro correo para crear el propietario.",
  password_invalid: "La contraseña debe tener al menos 12 caracteres y como máximo 72 bytes.",
  name_invalid: "Ingrese un nombre de propiedad de hasta 200 caracteres.",
  slug_invalid: "El identificador debe tener de 2 a 64 letras minúsculas, números o guiones.",
  timezone_invalid: "Ingrese una zona horaria IANA válida, como America/Costa_Rica.",
  currency_invalid: "Ingrese un código de moneda de tres letras, como CRC o USD.",
  scale_invalid: "Seleccione entre 0 y 3 decimales.",
  check_in_invalid: "Ingrese una hora de entrada válida.",
  check_out_invalid: "Ingrese una hora de salida válida.",
} as const;

const time = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
const firstRunSchema = z.object({
  display_name: z.string().trim().min(1).max(120),
  email: z.email().max(254),
  password: z
    .string()
    .refine(
      (password) =>
        Array.from(password).length >= 12 &&
        Buffer.byteLength(password) <= 72 &&
        !password.includes("\0"),
    ),
  name: z.string().trim().min(1).max(200),
  slug: z.string().regex(/^[a-z0-9-]{2,64}$/),
  timezone: z.string().regex(/^[A-Za-z_]+(\/[A-Za-z0-9_+-]+)+$/),
  currency: z.string().regex(/^[A-Z]{3}$/),
  scale: z.enum(["0", "1", "2", "3"]),
  check_in: z.string().regex(time),
  check_out: z.string().regex(time),
});

type Result = { status: "created" | "closed" } | { status: "error"; message: string };

export const SETUP_TOKEN_REQUIRED =
  "Defina POSADA_SETUP_TOKEN en el entorno del servidor y reinicie la aplicación.";
export const SETUP_UNAVAILABLE =
  "La configuración inicial no está disponible en este momento. Revise la configuración del servidor e intente de nuevo.";

function configuredToken() {
  const token = process.env.POSADA_SETUP_TOKEN;
  return token?.trim() ? token : undefined;
}

export function hasSetupToken() {
  return configuredToken() !== undefined;
}

function tokenDigest(value: string) {
  return createHash("sha256").update(value).digest();
}

function validationMessage(reason: string) {
  return Object.hasOwn(validationMessages, reason)
    ? validationMessages[reason as keyof typeof validationMessages]
    : "Revise los datos de la configuración inicial.";
}

export async function createFirstRun(form: FormData): Promise<Result> {
  const expected = configuredToken();
  if (!expected) return { status: "error", message: SETUP_TOKEN_REQUIRED };

  const token = form.get("token");
  if (typeof token !== "string" || !timingSafeEqual(tokenDigest(token), tokenDigest(expected))) {
    return { status: "error", message: "El token de configuración es incorrecto." };
  }

  const input = Object.fromEntries(
    Object.keys(firstRunSchema.shape).map((field) => [field, form.get(field)]),
  );
  const parsed = firstRunSchema.safeParse({
    ...input,
    email: typeof input.email === "string" ? input.email.trim().toLowerCase() : input.email,
    currency:
      typeof input.currency === "string" ? input.currency.trim().toUpperCase() : input.currency,
    timezone: typeof input.timezone === "string" ? input.timezone.trim() : input.timezone,
  });
  if (!parsed.success) {
    return {
      status: "error",
      message: validationMessage(`${String(parsed.error.issues[0]?.path[0])}_invalid`),
    };
  }

  try {
    const pool = await trustedChannelPool();
    if (!pool) return { status: "error", message: SETUP_UNAVAILABLE };
    await pool.query("select private.first_run_create($1::jsonb)", [JSON.stringify(parsed.data)]);
    return { status: "created" };
  } catch (error) {
    const db = error as { code?: string; detail?: string };
    if (db.code === "PT409") return { status: "closed" };
    if (db.code === "PT422") {
      return { status: "error", message: validationMessage(db.detail ?? "") };
    }
    // Avoid reporting raw database errors, which may carry credential inputs.
    return { status: "error", message: SETUP_UNAVAILABLE };
  }
}
