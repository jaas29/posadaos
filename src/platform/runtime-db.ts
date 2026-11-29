// Trusted Node-only infrastructure. Never import into a client component.
import { readFileSync } from "node:fs";
import pg from "pg";
import { isLocalDbUrl, localChannelPool } from "./local-db";
import { SUPABASE_ROOT_CA_2021 } from "./supabase-root-ca";

const SUPABASE_HOST = /(^|\.)supabase\.(com|co)$/;

export class RuntimeConfigurationError extends Error {
  constructor() {
    super("Configuración de base de datos de infraestructura inválida o ausente.");
  }
}

export function runtimeDbOptions(env: Record<string, string | undefined>) {
  const mode = env.POSADA_ENV_MODE ?? "local";
  if (mode !== "staging" && mode !== "live") throw new RuntimeConfigurationError();
  try {
    const url = new URL(env.POSADA_RUNTIME_DB_URL ?? "");
    // pg connection-string SSL flags override ssl options; refuse them entirely.
    if (
      !["postgres:", "postgresql:"].includes(url.protocol) ||
      !url.hostname ||
      !url.password ||
      // Plain role, or the Supabase shared-pooler form "posada_runtime.<project-ref>".
      !/^posada_runtime(?:\.[a-z0-9]{20})?$/.test(url.username) ||
      [...url.searchParams.keys()].some((key) => /ssl/i.test(key))
    ) {
      throw new RuntimeConfigurationError();
    }
    // Loopback rehearsal is explicit, staging-only, and retains certificate verification.
    if (
      isLocalDbUrl(url.href) &&
      !(mode === "staging" && env.POSADA_RUNTIME_LOOPBACK_TEST === "1")
    ) {
      throw new RuntimeConfigurationError();
    }
    const max = Number(env.POSADA_RUNTIME_DB_POOL_MAX ?? "4");
    if (!Number.isInteger(max) || max < 1 || max > 10) throw new RuntimeConfigurationError();
    // Supabase signs its database and pooler certificates with its own root CA, which
    // Node does not trust by default; pin it for Supabase hosts so verification still applies.
    const ca = env.POSADA_RUNTIME_DB_CA_FILE
      ? readFileSync(env.POSADA_RUNTIME_DB_CA_FILE, "utf8")
      : SUPABASE_HOST.test(url.hostname)
        ? SUPABASE_ROOT_CA_2021
        : undefined;
    return {
      connectionString: url.href,
      ssl: { rejectUnauthorized: true as const, ...(ca ? { ca } : {}) },
      max,
      connectionTimeoutMillis: 5000,
      idleTimeoutMillis: 30000,
      statement_timeout: 15000,
      query_timeout: 20000,
      application_name: "posada-runtime",
      allowExitOnIdle: true,
    };
  } catch {
    throw new RuntimeConfigurationError();
  }
}

let hosted: pg.Pool | undefined;
let hostedConfig: string | undefined;
export async function trustedChannelPool(env: Record<string, string | undefined> = process.env) {
  if ((env.POSADA_ENV_MODE ?? "local") === "local") return localChannelPool(env);
  // Validate on every call; never reuse a cached pool to mask broken configuration.
  const options = runtimeDbOptions(env);
  const signature = JSON.stringify(options);
  if (hosted && signature !== hostedConfig) throw new RuntimeConfigurationError();
  if (!hosted) {
    hostedConfig = signature;
    hosted = new pg.Pool(options);
    // Idle connection errors must not crash the process or print connection secrets.
    hosted.on("error", () => console.error("La conexión de infraestructura se interrumpió."));
  }
  return hosted;
}

/** Routes return an explicit unavailable outcome; the worker fails startup instead. */
export async function callbackChannelPool() {
  try {
    return await trustedChannelPool();
  } catch {
    return null;
  }
}

export async function closeRuntimePool() {
  const pool = hosted;
  hosted = undefined;
  hostedConfig = undefined;
  if (pool) await pool.end();
}
