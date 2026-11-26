// Long-running Node worker; hosted infrastructure is separate from staff RLS.
import { getPublicConfig } from "@/platform/config";
import { closeLocalChannelPool } from "@/platform/local-db";
import { trustedChannelPool, closeRuntimePool } from "@/platform/runtime-db";
import {
  createPostgresChannelRepository,
  createUnavailableChannelRepository,
  type ChannelJobRepository,
  type SqlPool,
} from "@/modules/channels";
import { readEmailConfig } from "@/modules/email";
import { readWhatsAppConfig } from "@/modules/whatsapp";
import { readPaymentConfig } from "@/modules/payments";
import { createChannelService } from "@/modules/channels";
import {
  OTA_PROVIDERS,
  createOtaConnector,
  createOtaSync,
  readOtaRuntime,
  type OtaConnector,
} from "@/modules/channels/ota";
import {
  createNestizAdapter,
  createNestizClient,
  createNestizSync,
  readNestizConfig,
} from "@/modules/channels/nestiz";
import { createChannelWorker, type RunSummary } from "./channel-worker";
import { workerWiring } from "./wiring";

const pollEnv = Number(process.env.POSADA_WORKER_POLL_MS);
const POLL_MS = Number.isInteger(pollEnv) && pollEnv >= 500 ? pollEnv : 30_000;

function log(message: string) {
  console.log(`[worker ${new Date().toISOString()}] ${message}`);
}

const config = getPublicConfig();

const pool: SqlPool | null = await trustedChannelPool();
if (!pool) throw new Error("La base de datos de infraestructura no está configurada.");
try {
  await pool.query("select 1");
} catch {
  throw new Error("No se pudo conectar a la base de datos de infraestructura.");
}
const repository: ChannelJobRepository = pool
  ? createPostgresChannelRepository(pool)
  : createUnavailableChannelRepository();
// P14/P15: only a configured runtime (local fake server) yields a connector; without access
// every OTA outbound job parks as provider_unconfigured.
const otaConnectors = OTA_PROVIDERS.map((p) => createOtaConnector(readOtaRuntime(p))).filter(
  (c): c is OtaConnector => c !== null,
);
// Nestiz: TEST MODE ONLY (simulated OTAs). Any other mode/key resolves to unconfigured.
const nestizConfig = readNestizConfig();
const nestizClient =
  nestizConfig.state === "configured"
    ? createNestizClient({ baseUrl: nestizConfig.baseUrl, apiKey: nestizConfig.apiKey })
    : null;
const wiring = workerWiring({
  email: readEmailConfig(),
  whatsapp: readWhatsAppConfig(),
  payments: readPaymentConfig(),
  sql: pool,
  otaConnectors,
  nestizAdapter: nestizClient ? createNestizAdapter({ client: nestizClient, sql: pool }) : null,
});
const inboundHandlers = wiring.inboundHandlers;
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

const once = process.argv.includes("--once");
if (!once) worker.start(POLL_MS, report);

// P14/P15 OTA sync pass (ARI planning + provider pulls) on the same cadence, never overlapping.
const otaSync = pool
  ? createOtaSync({
      sql: pool,
      channels: createChannelService({ repository }),
      connectors: Object.fromEntries(otaConnectors.map((c) => [c.provider, c])),
    })
  : null;
const nestizSync =
  nestizClient && nestizConfig.state === "configured"
    ? createNestizSync({
        sql: pool,
        channels: createChannelService({ repository }),
        client: nestizClient,
        accountRef: nestizConfig.accountRef,
      })
    : null;
let otaBusy = false;
let otaFlight: Promise<unknown> = Promise.resolve();
const otaTimer =
  otaSync && !once
    ? setInterval(() => {
        if (otaBusy) return;
        otaBusy = true;
        otaFlight = otaSync
          .runOnce()
          .then((s) => {
            if ("enqueued" in s.ari && s.ari.enqueued > 0)
              log(`ota: ARI en cola=${s.ari.enqueued}`);
            for (const a of s.accounts) {
              if (a.outcome !== "no_runtime" && a.outcome !== "pulled") {
                log(`ota: ${a.provider} ${a.outcome} (${a.code})`);
              }
            }
          })
          .then(async () => {
            if (!nestizSync) return;
            const n = await nestizSync.runOnce();
            for (const a of n.accounts) {
              if (a.outcome !== "pulled") log(`nestiz: ${a.outcome} (${a.code ?? "-"})`);
              else if ((a.received ?? 0) > 0) log(`nestiz: reservas recibidas=${a.received}`);
            }
          })
          .catch(() => log("ota: la sincronización falló; se reintentará"))
          .finally(() => {
            otaBusy = false;
          });
      }, POLL_MS)
    : null;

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
  const result = await worker.runOnce();
  report(result);
  process.exitCode = result.status === "ok" ? 0 : 1;
  await closeRuntimePool();
  await closeLocalChannelPool();
}
