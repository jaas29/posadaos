import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { OperationResult } from "@/contracts/result";
import { assertLocal } from "../../../tests/integration/helpers";
export const ROOT = resolve(import.meta.dirname, "../../..");
export const featuredGuest = "Elena Ficticia Quesada";
export const otaGuest = "Huésped de prueba Aiosell";
export const otaReference = (today: string) => `CLASE-BOOKING-${today}`;
export const channelPlanCode = "CLASE-ARI";

export function guardDemo() {
  const env = process.env;
  if (env.POSADA_SLOT !== "16" || env.POSADA_ENV_MODE !== "local") {
    throw new Error("La demostración requiere el slot 16 en modo local.");
  }
  if (existsSync(resolve(ROOT, "supabase/.temp/project-ref"))) {
    throw new Error("La CLI está vinculada a un proyecto remoto.");
  }
  for (const key of [
    "POSADA_LOCAL_DB_URL",
    "NEXT_PUBLIC_SUPABASE_URL",
    "SUPABASE_DB_URL",
    "DATABASE_URL",
    "POSADA_RUNTIME_DB_URL",
  ]) {
    const value = env[key];
    if (value) assertLocal(value);
  }
  for (const [key, port] of [
    ["POSADA_LOCAL_DB_URL", 55322],
    ["NEXT_PUBLIC_SUPABASE_URL", 55321],
  ] as const) {
    const value = env[key];
    if (!value || Number(new URL(value).port) !== port) {
      throw new Error(`${key} debe apuntar al slot 16. Ejecute pnpm db:start.`);
    }
  }
  return "http://127.0.0.1:3116";
}

export function expectOk<T>(result: OperationResult<T>, step: string): T {
  if (result.status !== "ok") throw new Error(`${step}: ${JSON.stringify(result)}`);
  return result.data;
}
