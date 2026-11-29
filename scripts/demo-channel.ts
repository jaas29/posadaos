import { addDays, localToday } from "@/contracts/dates";
import { createChannelService, createPostgresChannelRepository } from "@/modules/channels";
import { createAiosellAdapter } from "@/modules/channels/aiosell/adapter";
import {
  createAiosellClient,
  inventoryReadbackSchema,
  ratesReadbackSchema,
} from "@/modules/channels/aiosell/client";
import { aiosellBasic, readAiosellConfig } from "@/modules/channels/aiosell/config";
import { receiveAiosellWebhook } from "@/modules/channels/aiosell/receive";
import { createAiosellSync } from "@/modules/channels/aiosell/sync";
import { createChannelWorker } from "@/workers/channel-worker";
import { workerWiring } from "@/workers/wiring";
import { AIOSELL_TEST_ENV, aiosellFixture } from "../tests/fixtures/aiosell";
import { startAiosellFake } from "../tests/integration/aiosell-fake";
import { TYPES, USERS, VOLCAN, adminDb, signedIn } from "../tests/integration/helpers";
import { channelPlanCode, guardDemo, otaReference } from "./lib/demo/local";

type Fake = Awaited<ReturnType<typeof startAiosellFake>>;
const onDate = <T extends { startDate: string; endDate: string }>(updates: T[], date: string) =>
  updates.find((update) => update.startDate <= date && date <= update.endDate);

const receivedInventory = (calls: Fake["calls"]) =>
  calls
    .filter(({ path }) => path === "/update/sample-pms")
    .flatMap(({ body }) => inventoryReadbackSchema.parse(body).updates);

async function main() {
  const origin = guardDemo();
  const config = readAiosellConfig(AIOSELL_TEST_ENV);
  if (config.state !== "configured") throw new Error(config.message);
  const { client, actor } = await signedIn(USERS.owner);
  const today = localToday(actor.property.timezone);
  const reference = otaReference(today);
  const plan = await client
    .from("rate_plans")
    .select("id")
    .eq("property_id", VOLCAN)
    .eq("code", channelPlanCode)
    .single();
  if (plan.error || !plan.data) throw new Error("Cargue primero pnpm demo:showcase.");
  const db = adminDb();
  let fake: Fake | undefined;
  try {
    const reason = "Aiosell simulado en loopback para la clase";
    const account = await client.rpc("aiosell_configure", {
      p_property_id: VOLCAN,
      p_enabled: true,
      p_reason: reason,
    });
    if (account.error) throw new Error(account.error.message);
    const mapping = await client.rpc("ota_mapping_set", {
      p_property_id: VOLCAN,
      p_provider: "aiosell",
      p_room_type_id: TYPES.standard,
      p_rate_plan_id: plan.data.id,
      p_external_room_id: "suite",
      p_external_rate_id: "suite-d-cp",
      p_reason: reason,
    });
    if (mapping.error) throw new Error(mapping.error.message);

    fake = await startAiosellFake();
    // The only Aiosell transport in this process rewrites the pinned sandbox URL to
    // a loopback listener, fails other URLs, and rejects redirects.
    const vendor = createAiosellClient(config, fake.fetch);
    const repository = createPostgresChannelRepository(db);
    const sync = createAiosellSync(db, createChannelService({ repository }), vendor);
    const worker = createChannelWorker({
      workerId: "clase-aiosell",
      repository,
      ...workerWiring({
        sql: db,
        aiosellAdapter: createAiosellAdapter(vendor, db),
        email: { state: "unconfigured", reason: "not_set", message: "Correo desactivado" },
      }),
    });
    async function drain() {
      for (let pass = 0; pass < 6; pass++) {
        const result = await worker.runOnce();
        if (result.status !== "ok") throw new Error(`Cola no disponible: ${result.code}`);
        if (
          result.results.some(({ result }) => result !== "succeeded" && result !== "superseded")
        ) {
          throw new Error(`Trabajo pendiente de revisión: ${JSON.stringify(result.results)}`);
        }
        if (result.claimed === 0) return;
      }
      throw new Error("La cola de demostración aún tiene trabajo.");
    }
    async function publish() {
      const error = await sync.runOnce();
      if (error) throw new Error(`Aiosell simulado: ${error}`);
      await drain();
    }
    async function lookup() {
      const { rows } = await db.query<{ id: string; code: string; status: string; source: string }>(
        `select id, code, status, source from public.reservations
         where property_id = $1 and source_reference = $2`,
        [VOLCAN, reference],
      );
      if (rows.length > 1) throw new Error("El evento creó una reserva duplicada.");
      return rows[0];
    }
    const existing = await lookup();
    console.log(
      "1/3 · Aiosell simulado (loopback): publicar disponibilidad, tarifas y restricciones.",
    );
    await publish();
    const availability = receivedInventory(fake.calls);
    const rateUpdates = fake.calls
      .filter(({ path, body }) => path === "/update-rates/sample-pms" && !body.toChannels)
      .flatMap(({ body }) => ratesReadbackSchema.parse(body).updates);
    const before = onDate(availability, today)?.rooms[0]?.available;
    if (!existing && (before === undefined || before < 1 || !onDate(rateUpdates, today))) {
      throw new Error(
        "No se observó el envío inicial de cupo y tarifa. Restablezca con pnpm demo:showcase.",
      );
    }
    if (before !== undefined && rateUpdates.length) {
      console.table(
        Array.from({ length: 7 }, (_, offset) => {
          const date = addDays(today, offset);
          return {
            Noche: date,
            "Cupo recibido": onDate(availability, date)?.rooms[0]?.available,
            "Tarifa recibida (INR)": onDate(rateUpdates, date)?.rates[0]?.rate,
          };
        }),
      );
    } else {
      console.log("El cupo y la tarifa ya se publicaron en este ensayo.");
    }
    fake.calls.length = 0;

    console.log(`2/3 · Booking.com simulado entrega ${reference} por el webhook de Aiosell.`);
    const payload = {
      ...aiosellFixture("book", reference, today, addDays(today, 1)),
      creditCard: undefined,
    };
    const response = await receiveAiosellWebhook(
      new Request(`${origin}/api/canales/aiosell`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: aiosellBasic(AIOSELL_TEST_ENV.POSADA_AIOSELL_WEBHOOK_SECRET),
        },
        body: JSON.stringify(payload),
      }),
      config,
      async () => db,
    );
    if (!response.ok || !(await response.json()).success)
      throw new Error(`El webhook no confirmó la recepción (${response.status}).`);
    await drain();
    const booking = await lookup();
    if (!booking || booking.status !== "confirmed" || booking.source !== "booking_com") {
      throw new Error("El worker no creó la reserva confirmada de Booking.com.");
    }
    console.log(`      Worker: ${booking.code} · Booking.com · Confirmada.`);

    console.log("3/3 · PosadaOS vuelve a calcular y publicar el cupo.");
    await publish();
    if (existing) {
      if (booking.id !== existing.id)
        throw new Error("La repetición modificó la identidad de la reserva.");
      console.log("      Evento repetido: misma reserva, sin descontar otra habitación.");
    } else {
      const after = onDate(receivedInventory(fake.calls), today)?.rooms[0]?.available;
      if (before === undefined || after !== before - 1) {
        throw new Error(`Se esperaba una habitación menos en el simulador: ${before} → ${after}`);
      }
      console.log(
        `      ${today} · Habitación Estándar: ${before} → ${after} disponibles en el simulador.`,
      );
    }
    console.log(
      `Hoy: ${origin}/hoy?vista=llegadas\nReserva: ${origin}/reservas/${booking.id}\nCanales: ${origin}/canales/aiosell`,
    );
  } finally {
    await Promise.all([db.end(), fake?.close()]);
  }
}

await main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
