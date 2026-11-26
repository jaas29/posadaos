// Secret-safe, read-only diagnostics. Does not claim/retry/clean up any work.
import { closeLocalChannelPool } from "@/platform/local-db";
import { trustedChannelPool, closeRuntimePool, runtimeDbOptions } from "@/platform/runtime-db";

try {
  if (process.argv.includes("--config-only")) {
    if ((process.env.POSADA_ENV_MODE ?? "local") !== "local") runtimeDbOptions(process.env);
    else {
      const { isLocalDbUrl } = await import("@/platform/local-db");
      if (!isLocalDbUrl(process.env.POSADA_LOCAL_DB_URL)) throw new Error();
    }
    console.log("Configuración de infraestructura válida (sin verificar conexión ni proveedores).");
  } else {
    const pool = await trustedChannelPool();
    if (!pool) throw new Error();
    const result = await pool.query(`select state, count(*)::int as count,
      min(created_at) as oldest_created_at,
      count(*) filter (where state = 'leased' and lease_expires_at < now())::int as expired_leases
      from public.channel_jobs group by state order by state`);
    const alerts = await pool.query(`select id, provider, state, attempts, last_error_code
      from public.channel_jobs where state in ('exhausted', 'needs_reconciliation', 'parked')
      order by updated_at, id limit 50`);
    console.log(JSON.stringify({ status: "ok", states: result.rows, alerts: alerts.rows }));
  }
} catch {
  console.error(
    "No se pudo validar o consultar la infraestructura; revise la configuración y los permisos.",
  );
  process.exitCode = 1;
} finally {
  await closeRuntimePool();
  await closeLocalChannelPool();
}
