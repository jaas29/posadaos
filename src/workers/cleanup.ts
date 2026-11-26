// Explicit maintenance, never called by runtime:check/jobs:status.
import { trustedChannelPool, closeRuntimePool } from "@/platform/runtime-db";
import { closeLocalChannelPool } from "@/platform/local-db";
try {
  const pool = await trustedChannelPool();
  if (!pool) throw new Error();
  const { rows } = await pool.query("select private.import_upload_cleanup() as deleted");
  console.log(JSON.stringify({ status: "ok", ...(rows[0] as { deleted: number }) }));
} catch {
  console.error("No se pudo limpiar las cargas privadas vencidas.");
  process.exitCode = 1;
} finally {
  await closeRuntimePool();
  await closeLocalChannelPool();
}
