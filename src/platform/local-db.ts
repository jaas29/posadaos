// Guarded local compatibility path. Hosted workers/callbacks use runtime-db.ts.
import type { SqlPool } from "@/modules/channels";

const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export function isLocalDbUrl(value: string | undefined): boolean {
  if (!value) return false;
  try {
    return LOOPBACK.has(new URL(value).hostname);
  } catch {
    return false;
  }
}

const globalPool = globalThis as typeof globalThis & { __posadaChannelPool?: Promise<SqlPool> };

export async function localChannelPool(
  env: Record<string, string | undefined> = process.env,
): Promise<SqlPool | null> {
  const url = env.POSADA_LOCAL_DB_URL;
  if ((env.POSADA_ENV_MODE ?? "local") !== "local" || !isLocalDbUrl(url)) return null;
  // Keep this guarded local compatibility export separate from hosted infrastructure.
  globalPool.__posadaChannelPool ??= import("pg").then(
    ({ default: pg }) => new pg.Pool({ connectionString: url, max: 4 }) as unknown as SqlPool,
  );
  return globalPool.__posadaChannelPool;
}

export async function closeLocalChannelPool() {
  const pool = await globalPool.__posadaChannelPool;
  delete globalPool.__posadaChannelPool;
  if (pool) await (pool as SqlPool & { end(): Promise<void> }).end();
}
