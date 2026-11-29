import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import type { SqlPool } from "@/modules/channels";
import { createChannelWorker } from "./channel-worker";
import { createWorkerRuntime } from "./runtime";

export const ONLINE_BATCH_SIZE = 8;
const TICK_BUDGET_MS = 25_000;
const SIGNATURE_MAX_AGE_SECONDS = 60;
const SECRET_FORMAT = /^[a-f0-9]{64}$/;

type TickOutcome =
  { status: "ok"; claimed: number } | { status: "busy" | "unavailable" | "timed_out" };

function reply(status: number, body: Record<string, unknown>) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export async function handleWorkerTick(
  request: Request,
  secret: string | undefined,
  run: (signedAt: number) => Promise<TickOutcome>,
) {
  if (!secret || !SECRET_FORMAT.test(secret)) {
    return reply(503, { mensaje: "El trabajador en línea no está configurado." });
  }
  const timestamp = request.headers.get("x-posada-timestamp") ?? "";
  const signature = request.headers.get("x-posada-signature") ?? "";
  const signedAt = Number(timestamp);
  const age = Math.floor(Date.now() / 1000) - signedAt;
  const valid =
    /^\d{10}$/.test(timestamp) &&
    age >= -5 &&
    age <= SIGNATURE_MAX_AGE_SECONDS &&
    SECRET_FORMAT.test(signature) &&
    timingSafeEqual(
      Buffer.from(signature, "hex"),
      createHmac("sha256", secret).update(`worker-tick:v1:${timestamp}`).digest(),
    );
  if (!valid) return reply(401, { mensaje: "Autorización del trabajador inválida." });
  try {
    const result = await run(signedAt);
    switch (result.status) {
      case "ok":
        return reply(200, { estado: "completado", trabajos: result.claimed });
      case "busy":
        return reply(200, { estado: "omitido" });
      case "timed_out":
        return reply(503, { mensaje: "Se agotó el tiempo del trabajador. La cola se reanudará." });
      case "unavailable":
        break;
    }
  } catch {
    // DB errors may contain credential, payload, or provider details.
  }
  return reply(503, { mensaje: "El trabajador no pudo completar el lote. Revise Canales." });
}

export async function runOnlineTick(
  getPool: () => Promise<SqlPool | null>,
  signedAt: number,
  budgetMs = TICK_BUDGET_MS,
): Promise<TickOutcome> {
  const token = randomUUID();
  const deadline = Date.now() + budgetMs;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function checkBudget() {
    if (Date.now() >= deadline) throw new Error("Se agotó el tiempo del trabajador.");
  }

  async function run(): Promise<TickOutcome> {
    const pool = await getPool();
    if (!pool) return { status: "unavailable" };
    // Gate new queries even if the response deadline passes mid-query. The online
    // lease remains in the DB until expiry if the instance is stopped or runs out of time.
    const sql: SqlPool = {
      query(text, values) {
        checkBudget();
        return pool.query(text, values);
      },
      connect() {
        checkBudget();
        return pool.connect();
      },
    };
    const locked = await sql.query(
      `update private.online_worker set token = $1,
         lease_expires_at = clock_timestamp() + interval '90 seconds',
         last_tick_at = $2
       where id and (last_tick_at is null or last_tick_at < $2)
         and (lease_expires_at is null or lease_expires_at <= clock_timestamp())
       returning id`,
      [token, signedAt],
    );
    if (!locked.rows.length) return { status: "busy" };
    let succeeded = false;
    try {
      const workerRuntime = createWorkerRuntime(sql);
      const batch = await createChannelWorker({
        workerId: `online-${token}`,
        repository: workerRuntime.repository,
        ...workerRuntime.wiring,
        batchSize: ONLINE_BATCH_SIZE,
        leaseMs: 60_000,
        deliveryDeadline: new Date(deadline),
      }).runOnce();
      if (batch.status !== "ok" || batch.results.some((item) => item.result === "lease_lost")) {
        return { status: "unavailable" };
      }
      if (workerRuntime.planAri) await sql.query("select public.ota_ari_plan(null)");
      succeeded = true;
      return { status: "ok", claimed: batch.claimed };
    } finally {
      await sql.query(
        `update private.online_worker set token = null, lease_expires_at = null,
           last_success_at = case when $2 then clock_timestamp() else last_success_at end
         where id and token = $1 and lease_expires_at > clock_timestamp()`,
        [token, succeeded],
      );
    }
  }

  try {
    return await Promise.race([
      run(),
      new Promise<TickOutcome>((resolve) => {
        timer = setTimeout(() => resolve({ status: "timed_out" }), budgetMs);
      }),
    ]);
  } catch {
    return { status: Date.now() >= deadline ? "timed_out" : "unavailable" };
  } finally {
    clearTimeout(timer);
  }
}
