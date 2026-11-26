// P08 browser journey on this slot with the SIMULATED TEST provider only (no real processor,
// card or money): reception creates a payment link, the guest completes the simulated hosted
// checkout, the provider's signed webhook reaches the real webhook route and the folio balance
// updates once. Reception sees the owner-only refund denial; the owner requests a refund,
// which stays pending until the durable worker delivers it and the provider confirms it.
import { expect, test, type Browser, type Page } from "@playwright/test";
import pg from "pg";
import { addDays, localToday } from "../../src/contracts/dates";
import { createPostgresChannelRepository, type SqlPool } from "../../src/modules/channels";
import { readEmailConfig } from "../../src/modules/email";
import { createFinanceService } from "../../src/modules/finance";
import { readPaymentConfig } from "../../src/modules/payments";
import { createChannelWorker } from "../../src/workers/channel-worker";
import { workerWiring } from "../../src/workers/wiring";
import { newKey, signedIn, stay, TYPES, USERS } from "../integration/helpers";

const PASSWORD = "Demo-Posada-2026";
let db: pg.Pool;
let reservationId: string;

test.beforeAll(async () => {
  db = new pg.Pool({ connectionString: process.env.POSADA_LOCAL_DB_URL, max: 3 });
  const config = readPaymentConfig(process.env);
  if (config.state !== "configured" || config.mode !== "test") {
    throw new Error("Pagos de prueba no configurados; ejecute `pnpm db:start`.");
  }
  await db.query(`truncate public.channel_jobs, public.payment_test_refunds,
    public.payment_test_checkouts, public.payment_requests restart identity cascade`);
  const reception = await signedIn(USERS.reception);
  const arrival = addDays(localToday("America/Costa_Rica"), 70);
  const created = await reception.service.createReservation({
    idempotencyKey: newKey("e2e-pay"),
    source: "direct",
    guest: { fullName: "Huésped Ficticio Pago", email: "pago.ficticio@example.test" },
    items: [stay(TYPES.standard, arrival, addDays(arrival, 2))],
  });
  if (created.status !== "ok") throw new Error(JSON.stringify(created));
  reservationId = created.data.reservationId;
  const finance = createFinanceService(reception.client, reception.actor);
  const folio = await finance.openFolio({
    idempotencyKey: newKey("open"),
    reservationId,
    currency: "USD",
  });
  if (folio.status !== "ok") throw new Error(JSON.stringify(folio));
  const charge = await finance.postEntry({
    idempotencyKey: newKey("charge"),
    folioId: folio.data.folioId,
    kind: "charge",
    amountMinor: "60000",
    currency: "USD",
    description: "Hospedaje ficticio",
    reason: "Prueba P08",
  });
  if (charge.status !== "ok") throw new Error(JSON.stringify(charge));
});
test.afterAll(async () => {
  await db?.query("truncate public.channel_jobs restart identity cascade");
  await db?.end();
});

async function workerPass() {
  const wiring = workerWiring({
    email: readEmailConfig(process.env),
    payments: readPaymentConfig(process.env),
    sql: db,
  });
  return createChannelWorker({
    workerId: `e2e-pay-${crypto.randomUUID()}`,
    repository: createPostgresChannelRepository(db as unknown as SqlPool),
    providers: wiring.providers,
    inboundHandlers: wiring.inboundHandlers,
  }).runOnce();
}

async function signIn(page: Page, email: string) {
  await page.goto("/ingresar");
  await page.getByLabel("Correo electrónico").fill(email);
  await page.getByLabel("Contraseña").fill(PASSWORD);
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page).toHaveURL(/\/hoy/);
}

async function asUser(browser: Browser, email: string) {
  const context = await browser.newContext({ locale: "es-CR", timezoneId: "America/Costa_Rica" });
  const page = await context.newPage();
  await signIn(page, email);
  await page.goto(`/folios/reserva/${reservationId}`);
  return { context, page };
}

const balance = (page: Page) => page.locator('[data-testid="folio-balance"][data-currency="USD"]');
const online = (page: Page) => page.locator('[data-testid="online-payments"][data-currency="USD"]');

test.describe.configure({ mode: "serial" });

test("payment link -> simulated hosted checkout -> signed webhook -> balance updates once; refund stays pending until confirmed", async ({
  browser,
}) => {
  const { context: receptionCtx, page } = await asUser(browser, USERS.reception);
  await expect(balance(page)).toHaveAttribute("data-minor", "60000");
  await expect(online(page).getByTestId("payment-mode")).toHaveAttribute("data-mode", "test");
  await expect(online(page)).toContainText("MODO DE PRUEBA");

  // Reception creates a hosted payment link for part of the balance.
  const form = page.getByRole("form", { name: "Crear enlace de pago en USD" });
  await form.getByLabel("Monto a cobrar (USD)").fill("300");
  await form.getByLabel("Concepto del cobro").fill("Depósito de la reserva");
  await form.getByRole("button", { name: "Crear enlace de pago" }).click();
  await expect(page.getByTestId("finance-result")).toContainText("Enlace de pago creado");
  const attempt = online(page).getByTestId("payment-attempt").first();
  await expect(attempt).toHaveAttribute("data-state", "open");
  // Creating a link moves no money.
  await expect(balance(page)).toHaveAttribute("data-minor", "60000");
  const href = await attempt.getByTestId("checkout-link").getAttribute("href");
  expect(href).toMatch(/^\/pago\/simulado\/simcs_[a-f0-9]{32}$/);

  // The guest (no staff session) opens the simulated hosted page: test-mode, no card fields.
  const guestCtx = await browser.newContext({ locale: "es-CR" });
  const guest = await guestCtx.newPage();
  await guest.goto(href!);
  await expect(guest.getByTestId("test-mode-banner")).toContainText("MODO DE PRUEBA");
  await expect(guest.getByTestId("hosted-amount")).toContainText("300");
  await expect(guest.locator("input:not([type=hidden])")).toHaveCount(0);
  await guest.getByRole("button", { name: "Pagar con tarjeta de prueba aprobada" }).click();
  // The return page only displays what the verified webhook produced.
  await expect(guest).toHaveURL(/\/pago\/resultado\/simcs_/);
  await expect(guest.getByTestId("payment-return")).toHaveAttribute("data-state", "paid");
  await guestCtx.close();

  await page.reload();
  await expect(attempt).toHaveAttribute("data-state", "paid");
  await expect(attempt.getByTestId("attempt-events")).toContainText("Pago confirmado");
  await expect(attempt.getByTestId("attempt-events")).toContainText("notificación firmada");
  await expect(balance(page)).toHaveAttribute("data-minor", "30000");
  const processorRows = page.locator('[data-testid="ledger-entry"][data-source="processor"]');
  await expect(processorRows).toHaveCount(1);
  await expect(processorRows.getByTestId("processor-badge")).toHaveText("Procesador · verificado");
  // Reception: refunds are owner-only.
  await expect(online(page).getByTestId("refund-unavailable")).toContainText(
    "solo un propietario/a",
  );
  await expect(page.getByRole("button", { name: "Confirmar solicitud de reembolso" })).toHaveCount(
    0,
  );
  await receptionCtx.close();

  // Owner requests a refund: queued, still not in the folio.
  const { context: ownerCtx, page: ownerPage } = await asUser(browser, USERS.owner);
  const ownerAttempt = online(ownerPage).getByTestId("payment-attempt").first();
  await ownerAttempt.getByText("Solicitar reembolso").click();
  const refundForm = ownerPage.getByRole("form", { name: "Solicitar reembolso" });
  await refundForm.getByLabel("Monto a reembolsar (USD)").fill("100");
  await refundForm.getByLabel("Motivo del reembolso").fill("Cambio de fechas (ficticio)");
  await refundForm.getByRole("button", { name: "Confirmar solicitud de reembolso" }).click();
  await expect(ownerPage.getByTestId("finance-result")).toContainText("Reembolso solicitado");
  const refund = ownerAttempt.getByTestId("payment-refund");
  await expect(refund).toHaveAttribute("data-state", "requested");
  await expect(balance(ownerPage)).toHaveAttribute("data-minor", "30000");

  // The durable worker delivers it; the simulated provider confirms with a signed webhook.
  expect(await workerPass()).toMatchObject({ claimed: 1, results: [{ result: "succeeded" }] });
  await ownerPage.reload();
  await expect(refund).toHaveAttribute("data-state", "succeeded");
  await expect(balance(ownerPage)).toHaveAttribute("data-minor", "40000");
  await expect(
    ownerPage.locator('[data-testid="ledger-entry"][data-source="processor"][data-kind="refund"]'),
  ).toHaveCount(1);
  await ownerCtx.close();
});
