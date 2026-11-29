// P11 browser journey on this slot: reception approves (sends) a saved e-mail draft, the durable
// outbox worker delivers it over SMTP to the LOCAL mail catcher, and a signed inbound reply
// posted to the real webhook route appears in the same thread. The HTTP worker trigger runs
// against the same database and local SMTP catcher.
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import pg from "pg";
import { addDays, localToday } from "../../src/contracts/dates";
import { readEmailConfig, signPayload } from "../../src/modules/email";
import { newKey, signedIn, stay, TYPES, USERS } from "../integration/helpers";
import { clearMessaging, ensureMessagingSchema } from "../integration/messaging-schema";

import { signedTickHeaders, WORKER_TICK_TEST_SECRET } from "../fixtures/online-worker";

const PASSWORD = "Demo-Posada-2026";
const GUEST_EMAIL = "sofia.correo@example.test";
let db: pg.Pool;
let catcher: string;
let secret: string;

test.beforeAll(async () => {
  db = new pg.Pool({ connectionString: process.env.POSADA_LOCAL_DB_URL, max: 3 });
  await ensureMessagingSchema(db);
  const externalAccounts = await db.query(
    "select 1 from public.channel_accounts where enabled and provider in ('aiosell', 'nestiz')",
  );
  if (externalAccounts.rows.length)
    throw new Error("Deshabilite los gestores de canales para esta prueba SMTP local.");
  await db.query("truncate public.channel_jobs restart identity cascade");
  await db.query(
    "update private.online_worker set token = null, lease_expires_at = null, last_success_at = null, last_tick_at = null",
  );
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
  await db.query(
    "update private.online_worker set token = null, lease_expires_at = null, last_success_at = null, last_tick_at = null",
  );
  await clearMessaging(db);
  await db?.end();
});

async function workerPass(
  request: APIRequestContext,
  timestamp: number,
  expectedJobs: number | null,
) {
  const response = await request.post("/api/worker/tick", {
    headers: signedTickHeaders(WORKER_TICK_TEST_SECRET, timestamp),
  });
  expect(response.status()).toBe(200);
  expect(await response.json()).toEqual(
    expectedJobs === null
      ? { estado: "omitido" }
      : { estado: "completado", trabajos: expectedJobs },
  );
}

async function signIn(page: Page, email: string = USERS.reception) {
  await page.goto("/ingresar");
  await page.getByLabel("Correo electrónico").fill(email);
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

  // An unauthenticated trigger cannot take the queued job.
  expect((await request.post("/api/worker/tick")).status()).toBe(401);
  // The durable worker delivers it to the local catcher, even if the trigger is repeated.
  const tickTime = Math.floor(Date.now() / 1000);
  await workerPass(request, tickTime, 1);
  await workerPass(request, tickTime, null);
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

  await workerPass(request, Math.max(tickTime + 1, Math.floor(Date.now() / 1000)), 1);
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

test("owner saves the sender and follows a queued test until local SMTP accepts it", async ({
  browser,
  page,
  request,
}) => {
  await db.query("truncate public.channel_jobs restart identity cascade");
  await fetch(`${catcher}/api/v1/messages`, { method: "DELETE" });

  const reception = await browser.newPage();
  await signIn(reception);
  await reception.goto("/configuracion/canales");
  await expect(reception.getByRole("button", { name: "Enviar correo de prueba" })).toHaveCount(0);
  await reception.close();

  try {
    await signIn(page, USERS.owner);
    await page.goto("/configuracion/canales");
    await expect(page.getByText("Correo: modo local")).toBeVisible();
    await page.getByText("Editar cuenta Correo electrónico · demo-volcan-correo").click();
    const form = page.getByTestId("channel-form-demo-volcan-correo");
    await form.getByLabel("Nombre del remitente").fill("Recepción de prueba");
    await form.getByRole("button", { name: "Guardar cuenta" }).click();
    await expect(page.getByTestId("config-success")).toContainText("Cuenta de canal guardada");
    await expect(page.getByRole("cell", { name: /Recepción de prueba/ })).toBeVisible();

    const recipient = page.getByLabel("Destinatario de la prueba");
    await expect(recipient).toHaveValue("reservas@demo-volcan.test");
    await recipient.fill("propietaria-prueba@example.test");
    await page.getByRole("button", { name: "Enviar correo de prueba" }).click();
    const status = page.getByTestId("email-last-send");
    await expect(status).toHaveText("Correo de prueba en cola.");
    await expect(recipient).toHaveValue("reservas@demo-volcan.test");
    const requestId = page.locator('input[name="requestId"]');
    const nextRequestId = await requestId.inputValue();
    expect((await (await fetch(`${catcher}/api/v1/messages`)).json()).total).toBe(0);

    await db.query(
      "update public.channel_jobs set created_at = now() - interval '4 minutes' where causation_id = 'email-test'",
    );
    await expect(status).toContainText("en cola: el procesador en segundo plano no está activo", {
      timeout: 15_000,
    });

    await expect(requestId).toHaveValue(nextRequestId);

    await workerPass(request, Math.floor(Date.now() / 1000), 1);
    await page.reload();
    await expect(status).toContainText("El servidor de correo aceptó el mensaje");
    const mails = await (await fetch(`${catcher}/api/v1/messages`)).json();
    expect(mails.messages).toEqual([
      expect.objectContaining({
        Subject: "Prueba de correo de PosadaOS",
        From: { Name: "Recepción de prueba", Address: "reservas@demo-volcan.test" },
        To: [expect.objectContaining({ Address: "propietaria-prueba@example.test" })],
      }),
    ]);
  } finally {
    await db.query(
      "update public.channel_accounts set sender_name = null where provider = 'email' and account_ref = 'demo-volcan-correo'",
    );
  }
});
