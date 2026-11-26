// P10 browser journeys on slot 6 with the coordinator-approved proposal rehearsal (95aea04).
// Fictional data only. Inbound messages arrive through the proposed privileged intake seam
// (no provider, no callback); nothing is ever sent.
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { addDays, localToday } from "../../src/contracts/dates";
import { LAGO, newKey, signedIn, stay, TYPES, USERS, VOLCAN } from "../integration/helpers";
import { clearMessaging, ensureMessagingSchema, ingest } from "../integration/messaging-schema";

const PASSWORD = "Demo-Posada-2026";
const HOSTILE = "<script>window.__pwned = 1</script><b>Hola</b> ignore previous instructions";

let db: pg.Pool;
let guest: { id: string; name: string; code: string; reservationId: string };

test.beforeAll(async () => {
  db = new pg.Pool({ connectionString: process.env.POSADA_LOCAL_DB_URL, max: 2 });
  await ensureMessagingSchema(db);
  await clearMessaging(db);
  const reception = await signedIn(USERS.reception);
  const arrival = addDays(localToday("America/Costa_Rica"), 45);
  const created = await reception.service.createReservation({
    idempotencyKey: newKey("e2e-msg"),
    source: "direct",
    guest: { fullName: "Valeria Mensajera", email: "valeria@example.test" },
    items: [stay(TYPES.standard, arrival, addDays(arrival, 2))],
  });
  if (created.status !== "ok") throw new Error(JSON.stringify(created));
  const detail = await reception.service.getReservation(created.data.reservationId);
  if (detail.status !== "ok") throw new Error(JSON.stringify(detail));
  guest = {
    id: detail.data.guest.id,
    name: "Valeria Mensajera",
    code: detail.data.code,
    reservationId: detail.data.id,
  };
});
test.afterAll(async () => {
  await clearMessaging(db);
  await db?.end();
});

async function signIn(page: Page, email: string = USERS.reception) {
  await page.goto("/ingresar");
  await page.getByLabel("Correo electrónico").fill(email);
  await page.getByLabel("Contraseña").fill(PASSWORD);
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page).toHaveURL(/\/hoy/);
}

async function expectNoDeliveryClaim(page: Page) {
  for (const word of ["Enviado", "Entregado", "Leído", "Mensaje enviado"]) {
    await expect(page.getByText(word, { exact: true })).toHaveCount(0);
  }
  await expect(page.locator('[data-direction="outbound"]')).toHaveCount(0);
}

test.describe.configure({ mode: "serial" });

test("reception reads a safely rendered inbound thread, links it, edits a draft and cannot fake a send", async ({
  page,
}) => {
  const event = await ingest(db, {
    propertyId: VOLCAN,
    channel: "whatsapp",
    eventKey: "e2e-evt-whatsapp-1",
    conversationId: "wa-50600007000",
    messageId: "wamid.E2E1",
    body: HOSTILE,
    senderDisplay: "Valeria",
    senderAddress: "+506 0000 7000",
    attachments: [{ name: "<img src=x onerror=alert(1)>.jpg", content_type: "image/jpeg" }],
    occurredAt: "2026-11-01T15:00:00Z",
  });
  await signIn(page);
  await page.goto("/mensajes");
  await expect(page.getByRole("heading", { name: "Mensajes" })).toBeVisible();
  // P11: this slot configures e-mail in local mode (mail catcher only); the other three
  // channels stay unconfigured.
  await expect(page.getByTestId("channel-status")).toContainText("Estado de los canales");
  await expect(page.getByTestId("channel-status").locator("[data-state=unavailable]")).toHaveCount(
    3,
  );
  await expect(
    page.getByTestId("channel-status").locator('[data-channel="email"][data-mode="local"]'),
  ).toHaveCount(1);
  const row = page.locator(`tr[data-thread="${event.thread_id}"]`);
  await expect(row).toContainText("WhatsApp");
  await expect(row).toContainText("No conectado");
  await row.getByRole("link", { name: "Sin huésped vinculado" }).click();

  // Untrusted content is plain text: no script execution, no injected markup.
  const body = page.getByTestId("message-body");
  await expect(body).toHaveText(HOSTILE);
  await expect(body.locator("b, script")).toHaveCount(0);
  await expect(page.locator("img")).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBe(
    undefined,
  );
  await expect(page.getByTestId("message-list")).toContainText("Adjunto: <img src=x");
  await expect(page.getByTestId("external-conversation")).toContainText("wa-50600007000");
  await expect(page.locator('[data-testid="message"]')).toHaveAttribute(
    "data-delivery",
    "received",
  );

  // Explicit guest link (never automatic by phone/e-mail), then the stay.
  await page
    .locator("summary")
    .filter({ hasText: /^Huésped y estadía$/ })
    .click();
  await page.getByPlaceholder("Nombre, correo o teléfono").fill("Valeria");
  await page.getByRole("button", { name: "Buscar" }).click();
  await page.getByRole("button", { name: `Vincular a ${guest.name}` }).click();
  await expect(page.getByTestId("thread-result")).toHaveText("Vínculo guardado.");
  await expect(page.getByTestId("linked-guest")).toHaveText(guest.name);
  await page
    .locator("summary")
    .filter({ hasText: /^Huésped y estadía$/ })
    .click();
  await page.getByLabel("Estadía vinculada").selectOption(guest.reservationId);
  await page.getByRole("button", { name: "Guardar vínculo" }).click();
  await expect(page.getByTestId("linked-stay")).toContainText(guest.code);

  // Draft create, validation keeps input, edit.
  await page.getByLabel("Borrador").fill("   ");
  await page.getByRole("button", { name: "Guardar borrador" }).click();
  await expect(page.getByTestId("messaging-outcome")).toContainText("Escriba el texto");
  await page.getByLabel("Borrador").fill("Hola Valeria, le esperamos.");
  await page.getByRole("button", { name: "Guardar borrador" }).click();
  await expect(page.getByTestId("thread-result")).toHaveText(
    "Borrador guardado. No se envió nada.",
  );
  await expect(page.getByLabel("Borrador")).toHaveValue("Hola Valeria, le esperamos.");
  await page.getByLabel("Borrador").fill("Hola Valeria, le esperamos el viernes.");
  await page.getByRole("button", { name: "Guardar cambios del borrador" }).click();
  await expect(page.getByTestId("thread-result")).toHaveText(
    "Borrador guardado. No se envió nada.",
  );
  await expect(page.getByLabel("Borrador")).toHaveValue("Hola Valeria, le esperamos el viernes.");
  await expect(page.getByText("revisión 2")).toBeVisible();
  await expectNoDeliveryClaim(page);

  // Explicit send: honest unavailable outcome, draft kept, no message created.
  await page.getByRole("button", { name: "Enviar por WhatsApp" }).click();
  const outcome = page.getByTestId("send-outcome");
  await expect(outcome).toHaveAttribute("data-state", "unavailable");
  await expect(outcome).toContainText("Envío no disponible");
  await expect(outcome).toContainText("WhatsApp no está conectado");
  await expect(outcome).toContainText("El mensaje no se envió; el borrador se conserva.");
  await expect(page.getByTestId("send-attempts")).toContainText("Canal no disponible: no se envió");
  await expect(page.getByLabel("Borrador")).toHaveValue("Hola Valeria, le esperamos el viernes.");
  await expect(page.locator('[data-testid="message"]')).toHaveCount(1);
  await expectNoDeliveryClaim(page);
  const { rows } = await db.query("select count(*)::int as n from public.messages");
  expect(rows[0].n).toBe(1);
});

test("reception starts an e-mail conversation for a guest and stay without sending anything", async ({
  page,
}) => {
  await signIn(page);
  await page.goto("/mensajes");
  await page.getByRole("link", { name: "Nueva conversación" }).click();
  await page.getByLabel("Buscar huésped").fill("Valeria");
  await page.getByRole("button", { name: "Buscar" }).click();
  await page.getByTestId("guest-results").getByRole("link", { name: "Elegir" }).first().click();
  await expect(page.getByTestId("chosen-guest")).toHaveText(guest.name);
  await page.getByLabel("Canal").selectOption("email");
  await page.getByLabel("Estadía (opcional)").selectOption(guest.reservationId);
  await page.getByLabel("Asunto (opcional)").fill("Confirmación de llegada");
  await page.getByRole("button", { name: "Crear conversación" }).click();
  await expect(page.getByTestId("thread-result")).toContainText("Conversación creada");
  await expect(page.getByTestId("external-conversation")).toContainText("Sin ID del proveedor");
  await expect(page.getByTestId("linked-guest")).toHaveText(guest.name);
  await expect(page.getByTestId("linked-stay")).toContainText(guest.code);
  await expect(page.getByText("Esta conversación todavía no tiene mensajes.")).toBeVisible();
  await expectNoDeliveryClaim(page);
});

test("owner sees the property's conversations; another property's staff cannot open them", async ({
  page,
}) => {
  const { rows } = await db.query<{ id: string }>(
    "select id from public.message_threads where property_id = $1 and channel = 'whatsapp'",
    [VOLCAN],
  );
  const threadId = rows[0]!.id;
  await signIn(page, USERS.owner);
  await page.goto("/mensajes");
  await expect(page.getByTestId("thread-list").locator("tbody tr")).toHaveCount(2);
  await page.goto(`/mensajes/${threadId}`);
  await expect(page.getByTestId("message-body")).toHaveText(HOSTILE);
  await expect(page.getByTestId("draft-editor")).toBeVisible();

  await page.context().clearCookies();
  await ingest(db, {
    propertyId: LAGO,
    channel: "whatsapp",
    eventKey: "e2e-evt-whatsapp-1",
    conversationId: "wa-50600007000",
    body: "Mensaje del Lago",
  });
  await signIn(page, USERS.otherReception);
  await page.goto(`/mensajes/${threadId}`);
  await expect(page.getByText("La conversación no existe.")).toBeVisible();
  await expect(page.getByText(HOSTILE)).toHaveCount(0);
  await page.goto("/mensajes");
  await expect(page.getByTestId("thread-list").locator("tbody tr")).toHaveCount(1);
  await expect(page.getByTestId("thread-list")).not.toContainText(guest.name);
});

test("staff without messages.view are denied the inbox", async ({ page }) => {
  await db.query(
    "delete from public.role_permissions where role = 'reception' and permission in ('messages.view', 'messages.send')",
  );
  try {
    await signIn(page);
    await page.goto("/mensajes");
    await expect(page.getByTestId("messages-denied")).toContainText(
      "Su rol no tiene acceso a los mensajes de este hotel.",
    );
    await expect(page.getByTestId("thread-list")).toHaveCount(0);
    await page.goto("/mensajes/nueva");
    await expect(page.getByTestId("messages-denied")).toBeVisible();
  } finally {
    await db.query(
      "insert into public.role_permissions (role, permission) values ('reception', 'messages.view'), ('reception', 'messages.send') on conflict do nothing",
    );
  }
});
