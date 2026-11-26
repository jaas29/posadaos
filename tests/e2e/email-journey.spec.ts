// P11 browser journey on this slot: reception approves (sends) a saved e-mail draft, the durable
// outbox worker delivers it over SMTP to the LOCAL mail catcher, and a signed inbound reply
// posted to the real webhook route appears in the same thread. The worker pass runs in the
// test process against the same database. Fictional data only; nothing leaves the machine.
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { addDays, localToday } from "../../src/contracts/dates";
import { createPostgresChannelRepository, type SqlPool } from "../../src/modules/channels";
import { readEmailConfig, signPayload } from "../../src/modules/email";
import { createChannelWorker } from "../../src/workers/channel-worker";
import { workerWiring } from "../../src/workers/wiring";
import { newKey, signedIn, stay, TYPES, USERS } from "../integration/helpers";
import { clearMessaging, ensureMessagingSchema } from "../integration/messaging-schema";

const PASSWORD = "Demo-Posada-2026";
const GUEST_EMAIL = "sofia.correo@example.test";
let db: pg.Pool;
let catcher: string;
let secret: string;

test.beforeAll(async () => {
  db = new pg.Pool({ connectionString: process.env.POSADA_LOCAL_DB_URL, max: 3 });
  await ensureMessagingSchema(db);
  await db.query("truncate public.channel_jobs restart identity cascade");
  await clearMessaging(db);
  const config = readEmailConfig(process.env);
  if (config.state !== "configured" || config.mode !== "local" || !config.inboundSecret) {
    throw new Error("Correo local no configurado; ejecute `pnpm db:start`.");
  }
  secret = config.inboundSecret;
  catcher = process.env.POSADA_MAIL_CATCHER_URL!;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(catcher)) throw new Error("Buzón local no configurado.");
  await fetch(`${catcher}/api/v1/messages`, { method: "DELETE" });
  const reception = await signedIn(USERS.reception);
  const arrival = addDays(localToday("America/Costa_Rica"), 50);
  const created = await reception.service.createReservation({
    idempotencyKey: newKey("e2e-mail"),
    source: "direct",
    guest: { fullName: "Sofía Correo", email: GUEST_EMAIL },
    items: [stay(TYPES.standard, arrival, addDays(arrival, 2))],
  });
  if (created.status !== "ok") throw new Error(JSON.stringify(created));
});
test.afterAll(async () => {
  await db.query("truncate public.channel_jobs restart identity cascade");
  await clearMessaging(db);
  await db?.end();
});

async function workerPass() {
  const wiring = workerWiring({ email: readEmailConfig(process.env), sql: db });
  return createChannelWorker({
    workerId: `e2e-${crypto.randomUUID()}`,
    repository: createPostgresChannelRepository(db as unknown as SqlPool),
    providers: wiring.providers,
    inboundHandlers: wiring.inboundHandlers,
  }).runOnce();
}

async function signIn(page: Page) {
  await page.goto("/ingresar");
  await page.getByLabel("Correo electrónico").fill(USERS.reception);
  await page.getByLabel("Contraseña").fill(PASSWORD);
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page).toHaveURL(/\/hoy/);
}

test.describe.configure({ mode: "serial" });

test("reception sends an approved e-mail draft, sees it sent, and the guest's reply lands in the thread", async ({
  page,
  request,
}) => {
  await signIn(page);
  await page.goto("/mensajes");
  const status = page.getByTestId("channel-status");
  await expect(status.locator('[data-channel="email"]')).toHaveAttribute("data-mode", "local");
  await expect(status).toContainText("Correo electrónico: local (buzón de pruebas");
  await expect(status.locator('[data-channel="whatsapp"]')).toHaveAttribute(
    "data-mode",
    "unconfigured",
  );

  // Start the conversation for the guest and write a draft (a draft is never sent by itself).
  await page.getByRole("link", { name: "Nueva conversación" }).click();
  await page.getByLabel("Buscar huésped").fill("Sofía");
  await page.getByRole("button", { name: "Buscar" }).click();
  await page.getByTestId("guest-results").getByRole("link", { name: "Elegir" }).first().click();
  await page.getByLabel("Canal").selectOption("email");
  await page.getByLabel("Asunto (opcional)").fill("Detalles de su llegada");
  await page.getByRole("button", { name: "Crear conversación" }).click();
  await expect(page.getByTestId("thread-result")).toContainText("Conversación creada");
  await expect(page.getByTestId("channel-mode")).toHaveAttribute("data-mode", "local");
  await page.getByLabel("Borrador").fill("Hola Sofía, ¿a qué hora llega el viernes?");
  await page.getByRole("button", { name: "Guardar borrador" }).click();
  await expect(page.getByTestId("thread-result")).toHaveText(
    "Borrador guardado. No se envió nada.",
  );
  expect((await (await fetch(`${catcher}/api/v1/messages`)).json()).total).toBe(0);

  // Explicit staff send: queued, not yet "sent".
  await page.getByRole("button", { name: "Enviar por Correo electrónico" }).click();
  const outcome = page.getByTestId("send-outcome");
  await expect(outcome).toHaveAttribute("data-state", "queued");
  await expect(outcome).toContainText("Mensaje en cola");
  const outbound = page.locator('[data-testid="message"][data-direction="outbound"]');
  await expect(outbound).toHaveAttribute("data-delivery", "queued");
  await expect(outbound.getByTestId("delivery-state")).toHaveText("En cola");
  await expect(page.getByTestId("send-attempts")).toContainText("Puesto en cola de envío");
  await expect(page.getByLabel("Borrador")).toHaveValue("");

  // The durable worker delivers it to the local catcher; the thread then shows "Enviado".
  expect(await workerPass()).toMatchObject({ claimed: 1, results: [{ result: "succeeded" }] });
  await page.reload();
  await expect(outbound).toHaveAttribute("data-delivery", "sent");
  await expect(outbound.getByTestId("delivery-state")).toHaveText("Enviado");
  const mails = (await (await fetch(`${catcher}/api/v1/messages`)).json()) as {
    messages: { MessageID: string; Subject: string; To: { Address: string }[] }[];
  };
  expect(mails.messages).toHaveLength(1);
  expect(mails.messages[0]).toMatchObject({
    Subject: "Detalles de su llegada",
    To: [{ Address: GUEST_EMAIL }],
  });
  const sentId = `<${mails.messages[0]!.MessageID}>`;

  // A forged webhook is refused by the real route (no session needed, signature required).
  const reply = JSON.stringify({
    event_id: "e2e-reply-1",
    message_id: "<e2e-reply-1@mail.example.test>",
    in_reply_to: sentId,
    references: [sentId],
    from: { address: GUEST_EMAIL, name: "Sofía Correo" },
    subject: "Re: Detalles de su llegada",
    html: '<p>Llego a las <b>4 pm</b>.</p><img src="https://tracker.example.test/p.gif"><script>window.__pwned=1</script>',
  });
  const ts = String(Math.floor(Date.now() / 1000));
  const forged = await request.post("/api/canales/correo/entrante", {
    data: reply,
    headers: {
      "content-type": "application/json",
      "x-posada-timestamp": ts,
      "x-posada-signature": signPayload("x".repeat(40), ts, reply),
    },
  });
  expect(forged.status()).toBe(401);
  const accepted = await request.post("/api/canales/correo/entrante", {
    data: reply,
    headers: {
      "content-type": "application/json",
      "x-posada-timestamp": ts,
      "x-posada-signature": signPayload(secret, ts, reply),
    },
  });
  expect(accepted.status()).toBe(202);
  // Duplicate delivery of the same event changes nothing.
  const duplicate = await request.post("/api/canales/correo/entrante", {
    data: reply,
    headers: {
      "content-type": "application/json",
      "x-posada-timestamp": ts,
      "x-posada-signature": signPayload(secret, ts, reply),
    },
  });
  expect(duplicate.status()).toBe(202);
  expect(await duplicate.json()).toMatchObject({ code: "duplicate_ignored" });

  expect(await workerPass()).toMatchObject({ claimed: 1, results: [{ result: "succeeded" }] });
  await page.reload();
  const inbound = page.locator('[data-testid="message"][data-direction="inbound"]');
  await expect(inbound).toHaveCount(1);
  await expect(inbound.getByTestId("message-body")).toHaveText("Llego a las 4 pm.");
  await expect(inbound).toContainText("Sofía Correo");
  await expect(inbound).toContainText(GUEST_EMAIL);
  await expect(page.locator("main img, [data-testid=message-list] img")).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBe(
    undefined,
  );
  await expect(page.locator('[data-testid="message"]')).toHaveCount(2);
});
