import { expect, test, type Page } from "@playwright/test";
import { aiosellBasic } from "../../src/modules/channels/aiosell/config";
import {
  AIOSELL_BOOKING_KIND,
  createAiosellInboundHandler,
} from "../../src/modules/channels/aiosell/inbound";
import {
  createPostgresChannelRepository,
  createStaticProviderRegistry,
} from "../../src/modules/channels";
import { createChannelWorker } from "../../src/workers/channel-worker";
import { AIOSELL_TEST_ENV, aiosellFixture } from "../fixtures/aiosell";
import { adminDb, newKey, PASSWORD, USERS, VOLCAN } from "../integration/helpers";
import { night, RATE_PLAN } from "../integration/ota-support";

async function signIn(page: Page, email: string) {
  await page.goto("/ingresar");
  await page.getByLabel("Correo electrónico").fill(email);
  await page.getByLabel("Contraseña").fill(PASSWORD);
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page).toHaveURL(/\/hoy/);
}

test("Aiosell callback, reception conflict alert, and owner product mapping", async ({
  page,
  request,
}) => {
  const sql = adminDb();
  const bookingId = newKey("aiosell-ui");
  const payload = aiosellFixture("book", bookingId, night(5), night(7));
  const endpoint = "/api/canales/aiosell";
  const plan = RATE_PLAN;
  try {
    await sql.query(
      `insert into public.rate_plans (id, property_id, code, name, currency, stay_length_basis)
      values ($1, $2, 'ARI-E2E', 'Tarifa ficticia Aiosell E2E', 'INR', 'arrival_night') on conflict (id) do nothing`,
      [plan, VOLCAN],
    );
    await signIn(page, USERS.owner);
    await page.goto("/canales");
    const card = page.getByTestId("channel-card-aiosell");
    await expect(
      card.getByRole("heading", { name: "Aiosell · modo prueba (sandbox compartido)" }),
    ).toBeVisible();
    await card.getByRole("link", { name: /Ver mapeos y conflictos/ }).click();
    await page
      .locator("form")
      .filter({ has: page.getByRole("button", { name: /Habilitar sandbox/ }) })
      .getByLabel("Motivo")
      .fill("Prueba ficticia de interfaz");
    await page.getByRole("button", { name: /Habilitar sandbox/ }).click();
    await expect(page.getByText("Cambio guardado.")).toBeVisible();

    expect((await request.post(endpoint, { data: payload })).status()).toBe(401);
    const receipt = await request.post(endpoint, {
      data: payload,
      headers: { Authorization: aiosellBasic(AIOSELL_TEST_ENV.POSADA_AIOSELL_WEBHOOK_SECRET) },
    });
    expect(receipt.status()).toBe(200);
    expect(await receipt.json()).toEqual({
      success: true,
      message: "Reservation Updated Successfully",
    });
    const worker = createChannelWorker({
      workerId: "aiosell-e2e",
      repository: createPostgresChannelRepository(sql),
      providers: createStaticProviderRegistry([]),
      inboundHandlers: { [AIOSELL_BOOKING_KIND]: createAiosellInboundHandler(sql) },
    });
    await worker.runOnce();

    await page.context().clearCookies();
    await signIn(page, USERS.reception);
    await page.getByRole("link", { name: /Ver conflictos de Aiosell/ }).click();
    await expect(page).toHaveURL(/\/canales\/aiosell#conflictos/);
    await expect(page.getByRole("heading", { name: `Booking.com · ${bookingId}` })).toBeVisible();
    await expect(
      page.getByText("Habitación o tarifa del canal sin mapeo", { exact: false }),
    ).toBeVisible();
    await expect(page.getByRole("button", { name: "Cerrar conflicto" })).toHaveCount(0);

    await page.context().clearCookies();
    await signIn(page, USERS.owner);
    await page.goto("/canales/aiosell");
    await page.getByLabel("Tipo de habitación").selectOption({ label: "Habitación Estándar" });
    await page.getByLabel("Plan tarifario").selectOption({ value: plan });
    await page.getByLabel("Habitación de Aiosell").selectOption("suite");
    await page.getByLabel("Tarifa de Aiosell").selectOption("suite-d-cp");
    await page
      .locator("form")
      .filter({ has: page.getByRole("button", { name: "Guardar mapeo" }) })
      .getByLabel("Motivo")
      .fill("Mapeo ficticio de interfaz");
    await page.getByRole("button", { name: "Guardar mapeo" }).click();
    await expect(page.getByText("Cambio guardado.")).toBeVisible();
    await expect(page.getByText("→ suite / suite-d-cp", { exact: false })).toBeVisible();

    const conflict = page
      .getByRole("listitem")
      .filter({ has: page.getByRole("heading", { name: `Booking.com · ${bookingId}` }) });
    await conflict.getByLabel("Motivo").fill("Incidencia ficticia revisada");
    await conflict.getByRole("button", { name: "Cerrar conflicto" }).click();
    await expect(page.getByText("No hay conflictos abiertos.")).toBeVisible();
  } finally {
    await sql.query(`delete from public.channel_job_events where job_id in (select id from public.channel_jobs where provider = 'aiosell');
      delete from public.channel_jobs where provider = 'aiosell';
      delete from public.ota_reservation_conflicts where provider = 'aiosell';
      delete from public.ota_reservation_events where provider = 'aiosell';
      delete from public.ota_product_mappings where provider = 'aiosell';
      delete from public.ota_channel_settings where provider = 'aiosell';
      delete from public.channel_accounts where provider = 'aiosell';
      delete from public.rate_plans where code = 'ARI-E2E';`);
    await sql.end();
  }
});
