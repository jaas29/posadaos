// Long-running Node worker; hosted infrastructure is separate from staff RLS.
import { getPublicConfig } from "@/platform/config";
import { closeLocalChannelPool } from "@/platform/local-db";
import { trustedChannelPool, closeRuntimePool } from "@/platform/runtime-db";
import { createChannelWorker, type RunSummary } from "./channel-worker";
import { createWorkerRuntime } from "./runtime";

const pollEnv = Number(process.env.POSADA_WORKER_POLL_MS);
const POLL_MS = Number.isInteger(pollEnv) && pollEnv >= 500 ? pollEnv : 30_000;

function log(message: string) {
  console.log(`[worker ${new Date().toISOString()}] ${message}`);
}

const config = getPublicConfig();

const pool = await trustedChannelPool();
if (!pool) throw new Error("La base de datos de infraestructura no está configurada.");
try {
  await pool.query("select 1");
} catch {
  throw new Error("No se pudo conectar a la base de datos de infraestructura.");
}
const { repository, wiring, createSync } = createWorkerRuntime(pool);
const { inboundHandlers } = wiring;
const worker = createChannelWorker({
  workerId: `worker-${process.pid}`,
  repository,
  providers: wiring.providers,
  inboundHandlers,
  logger: { info: log, warn: log },
});

let lastCode: string | null = null;
function report(summary: RunSummary) {
  if (summary.status === "store_unavailable") {
    if (summary.code !== lastCode) log(`inactivo: ${summary.message} (${summary.code})`);
    lastCode = summary.code;
    return;
  }
  lastCode = null;
  if (summary.claimed > 0) {
    const counts = new Map<string, number>();
    for (const r of summary.results) counts.set(r.result, (counts.get(r.result) ?? 0) + 1);
    log(`procesados ${summary.claimed}: ${[...counts].map(([k, v]) => `${k}=${v}`).join(" ")}`);
  }
}

const reconcile = process.argv.includes("--reconcile");
const once = process.argv.includes("--once") || reconcile;
if (!once) worker.start(POLL_MS, report);

// P14/P15 OTA sync pass (ARI planning + provider pulls) on the same cadence, never overlapping.
const { otaSync, nestizSync, aiosellSync } = createSync();
async function runAiosellSync() {
  const code = await aiosellSync?.runOnce();
  if (code) log(`aiosell: error al consultar reservas (${code})`);
  return !code;
}

async function runSync() {
  const aiosellOk = await runAiosellSync().catch(() => {
    log("aiosell: la sincronización falló; se reintentará");
    return false;
  });
  const ota = await otaSync.runOnce();
  if ("enqueued" in ota.ari && ota.ari.enqueued > 0) log(`ota: ARI en cola=${ota.ari.enqueued}`);
  for (const a of ota.accounts) {
    if (a.outcome !== "no_runtime" && a.outcome !== "pulled") {
      log(`ota: ${a.provider} ${a.outcome} (${a.code})`);
    }
  }
  const nestiz = await nestizSync?.runOnce();
  for (const a of nestiz?.accounts ?? []) {
    if (a.outcome !== "pulled") log(`nestiz: ${a.outcome} (${a.code ?? "-"})`);
    else if ((a.received ?? 0) > 0) log(`nestiz: reservas recibidas=${a.received}`);
  }
  return (
    aiosellOk &&
    !("error" in ota.ari) &&
    ota.accounts.every((a) => a.outcome === "pulled" || a.outcome === "no_runtime") &&
    (nestiz?.accounts.every((a) => a.outcome === "pulled") ?? true)
  );
}

let otaBusy = false;
let otaFlight: Promise<unknown> = Promise.resolve();
const otaTimer = once
  ? null
  : setInterval(() => {
      if (otaBusy) return;
      otaBusy = true;
      otaFlight = runSync()
        .catch(() => log("ota: la sincronización falló; se reintentará"))
        .finally(() => {
          otaBusy = false;
        });
    }, POLL_MS);

let stopping = false;
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    if (stopping) return;
    stopping = true;
    if (otaTimer) clearInterval(otaTimer);
    // A supervisor may force termination after this bound. Token-checked leases
    // and idempotent intake recover work whose final acknowledgement was lost.
    const deadline = setTimeout(() => {
      log("Tiempo de apagado agotado; el trabajo pendiente se recuperará por lease.");
      process.exit(1);
    }, 25_000);
    void Promise.all([worker.stop(), otaFlight])
      .then(async () => {
        await closeRuntimePool();
        await closeLocalChannelPool();
        clearTimeout(deadline);
        log("detenido");
      })
      .catch(() => {
        log("No se pudo cerrar el trabajador; revise la cola antes de reiniciar.");
        process.exitCode = 1;
      });
  });
}

// Readiness is announced only after shutdown handlers are installed.
log(`modo=${config.POSADA_ENV_MODE}`);
log(
  `cola de canales: almacén=${repository.mode}; manejadores de entrada=${Object.keys(inboundHandlers).length}; ` +
    `proveedores: ${wiring.summary}.`,
);

if (once) {
  try {
    if (reconcile) {
      const ok = await runSync();
      log(ok ? "Conciliación terminada." : "Conciliación con errores; revise Canales.");
      process.exitCode = ok ? 0 : 1;
    } else {
      await runAiosellSync().catch(() => log("aiosell: la sincronización falló; se reintentará"));
      const result = await worker.runOnce();
      report(result);
      process.exitCode = result.status === "ok" ? 0 : 1;
    }
  } catch {
    log("La ejecución del trabajador falló; revise Canales.");
    process.exitCode = 1;
  } finally {
    await closeRuntimePool();
    await closeLocalChannelPool();
  }
}
