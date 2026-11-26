// P12 browser journey on this slot: a signed WhatsApp webhook posted to the real route lands in
// the inbox, reception replies inside the 24-hour window, the durable worker delivers the reply
// to a LOCAL FAKE Graph API started here, and status webhooks move it to "Entregado" and
// "Leído". The worker pass runs in the test process. Fictional data only; nothing reaches Meta.
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { createPostgresChannelRepository, type SqlPool } from "../../src/modules/channels";
import { readEmailConfig } from "../../src/modules/email/config";
import { readWhatsAppConfig, SIGNATURE_HEADER } from "../../src/modules/whatsapp";
import { createChannelWorker } from "../../src/workers/channel-worker";
import { workerWiring } from "../../src/workers/wiring";
import {
  inboundTextWebhook,
  signed,
  startFakeGraph,
  statusWebhook,
  type FakeGraph,
} from "../fixtures/fake-graph";
import { USERS, VOLCAN } from "../integration/helpers";
import { clearMessaging, ensureMessagingSchema } from "../integration/messaging-schema";

const PASSWORD = "Demo-Posada-2026";
const WA_ID = "50600006655";
let db: pg.Pool;
let graph: FakeGraph;
let accountRef: string;
let appSecret: string;
let verifyToken: string;

test.beforeAll(async () => {
  db = new pg.Pool({ connectionString: process.env.POSADA_LOCAL_DB_URL, max: 3 });
  await ensureMessagingSchema(db);
  await db.query("truncate public.channel_jobs restart identity cascade");
  await clearMessaging(db);
  const server = readWhatsAppConfig(process.env);
  if (server.state !== "configured" || server.mode !== "local") {
    throw new Error("WhatsApp local no configurado; ejecute `pnpm db:start`.");
  }
  accountRef = server.accountRef;
  appSecret = server.appSecret;
  verifyToken = server.verifyToken;
  graph = await startFakeGraph();
  await db.query("delete from public.channel_accounts where channel = 'whatsapp'");
  await db.query(
    `insert into public.channel_accounts (property_id, channel, provider, account_ref)
       values ($1, 'whatsapp', 'whatsapp', $2)`,
    [VOLCAN, accountRef],
  );
});
test.afterAll(async () => {
  await db.query("truncate public.channel_jobs restart identity cascade");
  await clearMessaging(db);
  await db.query("delete from public.channel_accounts where channel = 'whatsapp'");
  await graph?.close();
  await db?.end();
});

async function workerPass() {
  const whatsapp = readWhatsAppConfig({
    ...process.env,
    POSADA_WHATSAPP_GRAPH_BASE_URL: graph.url,
  });
  const wiring = workerWiring({ email: readEmailConfig({}), whatsapp, sql: db });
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

test("an inbound WhatsApp message appears, reception replies, and the delivery status is shown", async ({
  page,
  request,
}) => {
  // Verification handshake against the real route (no session).
  const handshake = await request.get(
    `/api/canales/whatsapp?hub.mode=subscribe&hub.verify_token=${encodeURIComponent(verifyToken)}&hub.challenge=8675309`,
  );
  expect(handshake.status()).toBe(200);
  expect(await handshake.text()).toBe("8675309");
  const wrongToken = await request.get(
    "/api/canales/whatsapp?hub.mode=subscribe&hub.verify_token=incorrecto&hub.challenge=1",
  );
  expect(wrongToken.status()).toBe(403);

  // A forged webhook is refused; the signed one is accepted, and a redelivery is a duplicate.
  const payload = inboundTextWebhook({
    phoneNumberId: accountRef,
    waId: WA_ID,
    wamid: "wamid.E2E.IN1",
    text: "Hola, ¿puedo hacer el check-in a las 11?",
    name: "Camila Ficticia",
  });
  const { raw, signature } = signed(payload, appSecret);
  const forged = await request.post("/api/canales/whatsapp", {
    data: raw,
    headers: {
      "content-type": "application/json",
      [SIGNATURE_HEADER]: signed(payload, "clave-falsa-ficticia-000").signature,
    },
  });
  expect(forged.status()).toBe(401);
  const accepted = await request.post("/api/canales/whatsapp", {
    data: raw,
    headers: { "content-type": "application/json", [SIGNATURE_HEADER]: signature },
  });
  expect(accepted.status()).toBe(200);
  expect(await accepted.json()).toMatchObject({ received: 1 });
  const duplicate = await request.post("/api/canales/whatsapp", {
    data: raw,
    headers: { "content-type": "application/json", [SIGNATURE_HEADER]: signature },
  });
  expect(await duplicate.json()).toMatchObject({ received: 0, duplicates: 1 });
  expect(await workerPass()).toMatchObject({ claimed: 1, results: [{ result: "succeeded" }] });

  // The inbound message appears in the inbox.
  await signIn(page);
  await page.goto("/mensajes");
  const status = page.getByTestId("channel-status");
  await expect(status.locator('[data-channel="whatsapp"]')).toHaveAttribute("data-mode", "local");
  const { rows } = await db.query<{ id: string }>(
    "select id from public.message_threads where channel = 'whatsapp' and external_conversation_id = $1",
    [WA_ID],
  );
  expect(rows).toHaveLength(1);
  const row = page.locator(`[data-thread="${rows[0]!.id}"]`);
  await expect(row).toBeVisible();
  await row.getByRole("link").click();
  const inbound = page.locator('[data-testid="message"][data-direction="inbound"]');
  await expect(inbound).toHaveCount(1);
  await expect(inbound.getByTestId("message-body")).toHaveText(
    "Hola, ¿puedo hacer el check-in a las 11?",
  );
  await expect(inbound).toContainText("Camila Ficticia");
  await expect(inbound).toContainText(`+${WA_ID}`);
  await expect(page.getByTestId("channel-mode")).toHaveAttribute("data-mode", "local");

  // Reception drafts and explicitly sends: queued, not yet "sent".
  await page.getByLabel("Borrador").fill("Hola Camila, sí: puede hacer el check-in a las 11.");
  await page.getByRole("button", { name: "Guardar borrador" }).click();
  await expect(page.getByTestId("thread-result")).toHaveText(
    "Borrador guardado. No se envió nada.",
  );
  await expect(page.getByTestId("whatsapp-window")).toContainText("abierta hasta");
  await page.getByRole("button", { name: "Enviar por WhatsApp" }).click();
  const outcome = page.getByTestId("send-outcome");
  await expect(outcome).toHaveAttribute("data-state", "queued");
  await expect(outcome).toContainText("Mensaje en cola para WhatsApp en modo local");
  const outbound = page.locator('[data-testid="message"][data-direction="outbound"]');
  await expect(outbound.getByTestId("delivery-state")).toHaveText("En cola");
  expect(graph.requests).toHaveLength(0);

  // The worker delivers it to the fake Graph API; the thread then shows "Enviado".
  expect(await workerPass()).toMatchObject({ claimed: 1, results: [{ result: "succeeded" }] });
  expect(graph.requests).toHaveLength(1);
  expect(graph.requests[0]!.body).toMatchObject({
    to: WA_ID,
    type: "text",
    text: { body: "Hola Camila, sí: puede hacer el check-in a las 11." },
  });
  await page.reload();
  await expect(outbound).toHaveAttribute("data-delivery", "sent");
  await expect(outbound.getByTestId("delivery-state")).toHaveText("Enviado");

  // Status webhooks: delivered, then read.
  const { rows: sent } = await db.query<{ external_message_id: string }>(
    "select external_message_id from public.messages where direction = 'outbound'",
  );
  const wamid = sent[0]!.external_message_id;
  for (const s of ["delivered", "read"]) {
    const body = signed(
      statusWebhook({ phoneNumberId: accountRef, wamid, status: s, recipient: WA_ID }),
      appSecret,
    );
    const res = await request.post("/api/canales/whatsapp", {
      data: body.raw,
      headers: { "content-type": "application/json", [SIGNATURE_HEADER]: body.signature },
    });
    expect(res.status()).toBe(200);
    expect(await workerPass()).toMatchObject({ results: [{ result: "succeeded" }] });
    await page.reload();
    await expect(outbound).toHaveAttribute("data-delivery", s);
    await expect(outbound.getByTestId("delivery-state")).toHaveText(
      s === "delivered" ? "Entregado" : "Leído",
    );
  }
  await expect(page.locator('[data-testid="message"]')).toHaveCount(2);
});

test("outside the window a free-text reply is refused explicitly and the draft is kept", async ({
  page,
}) => {
  const { rows } = await db.query<{ id: string }>(
    "select id from public.message_threads where channel = 'whatsapp' and external_conversation_id = $1",
    [WA_ID],
  );
  // Fictional time shift: the guest's last message is now two days old.
  await db.query(
    `update public.messages set provider_occurred_at = now() - interval '2 days',
       recorded_at = now() - interval '2 days' where thread_id = $1 and direction = 'inbound'`,
    [rows[0]!.id],
  );
  await signIn(page);
  await page.goto(`/mensajes/${rows[0]!.id}`);
  await page.getByLabel("Borrador").fill("¿Cómo estuvo su estadía?");
  await page.getByRole("button", { name: "Guardar borrador" }).click();
  await expect(page.getByTestId("whatsapp-window")).toContainText("cerrada desde");
  await page.getByRole("button", { name: "Enviar por WhatsApp" }).click();
  const outcome = page.getByTestId("send-outcome");
  await expect(outcome).toHaveAttribute("data-state", "template_required");
  await expect(outcome).toContainText("plantilla aprobada");
  await expect(page.getByLabel("Borrador")).toHaveValue("¿Cómo estuvo su estadía?");
  await expect(page.getByTestId("send-attempts")).toContainText("se requiere plantilla");
  expect(await workerPass()).toMatchObject({ claimed: 0 });
  expect(graph.requests).toHaveLength(1);
});
