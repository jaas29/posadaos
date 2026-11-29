import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { addDays, localToday } from "../../src/contracts/dates";
import { createFinanceService } from "../../src/modules/finance";
import {
  readPaymentConfig,
  resolvePaymentProvider,
  type SimulatedProvider,
} from "../../src/modules/payments";
import { createDatabaseRateRepository, createRateService } from "../../src/modules/rates";
import { newKey, signedIn, stay, TYPES, USERS } from "../integration/helpers";

const evidence = "docs/design/redesign-2026-11-15/implementation/RD06";
const propertyId = "10000000-0000-4000-8000-000000000001";
let reservationId: string;
let importedId: string;
let code: string;
let checkoutUrl: string;
let ratesUrl: string;
let db: pg.Pool;
test.setTimeout(180_000);
test.describe.configure({ mode: "serial" });

async function signIn(page: Page, email: string = USERS.owner) {
  await page.goto("/ingresar");
  await page.getByLabel("Correo electrónico").fill(email);
  await page.getByLabel("Contraseña").fill("Demo-Posada-2026");
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page).toHaveURL(/\/hoy/);
}
async function capture(page: Page, name: string) {
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByText("Cargando…", { exact: true })).toHaveCount(0);
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  });
  await page.screenshot({ path: `${evidence}/${name}.png`, fullPage: true });
}
async function reflow(page: Page) {
  const width = page.viewportSize()!.width;
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth), {
      message: `${new URL(page.url()).pathname} at ${width}px must fit the viewport`,
    })
    .toBeLessThanOrEqual(width);
}

test.beforeAll(async ({}, testInfo) => {
  db = new pg.Pool({ connectionString: process.env.POSADA_LOCAL_DB_URL, max: 1 });
  const owner = await signedIn(USERS.owner);
  const finance = createFinanceService(owner.client, owner.actor);
  const rates = createRateService({
    actor: owner.actor,
    repository: createDatabaseRateRepository(owner.client, { propertyIsFixture: true }),
    roomTypes: [{ id: TYPES.standard, name: "Estándar", maxOccupancy: 2 }],
  });
  const plan = await rates.configurePlan({
    idempotencyKey: newKey("rd06-plan"),
    reason: "Revisión de tarifas ficticia RD06",
    code: `RD06${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
    name: "Plan ficticio RD06",
    currency: "USD",
    chargesStatus: "configured",
    stayLengthBasis: "arrival_night",
    charges: [],
  });
  if (plan.status !== "ok") throw new Error(JSON.stringify(plan));
  ratesUrl = `/tarifas?plan=${plan.data.ratePlanId}&tipo=${TYPES.standard}`;
  async function booking(offset: number) {
    const arrival = addDays(localToday("America/Costa_Rica"), offset);
    const created = await owner.service.createReservation({
      idempotencyKey: newKey("rd06-ui"),
      source: "phone",
      guest: { fullName: "María Fernanda Rodríguez Villalobos de la Cruz Hernández (ficticia)" },
      items: [stay(TYPES.standard, arrival, addDays(arrival, 2))],
    });
    if (created.status !== "ok") throw new Error(JSON.stringify(created));
    return created.data.reservationId;
  }
  // Serial retries rerun beforeAll, and earlier attempts can still own inventory.
  const attempt = testInfo.repeatEachIndex * (testInfo.project.retries + 1) + testInfo.retry;
  const offset = 1700 + attempt * 4;
  reservationId = await booking(offset);
  importedId = await booking(offset + 2);
  const detail = await owner.service.getReservation(reservationId);
  if (detail.status !== "ok") throw new Error(JSON.stringify(detail));
  code = detail.data.code;
  for (const [currency, amountMinor, kind] of [
    ["USD", "9007199254740993", "charge"],
    ["CRC", "1250000", "payment"],
  ] as const) {
    const opened = await finance.openFolio({
      reservationId,
      currency,
      idempotencyKey: newKey("rd06-open"),
    });
    if (opened.status !== "ok") throw new Error(JSON.stringify(opened));
    const posted = await finance.postEntry({
      folioId: opened.data.folioId,
      currency,
      amountMinor,
      kind,
      description: "Evidencia ficticia de precisión",
      reason: "Revisión visual RD06",
      ...(kind === "payment" ? { paymentMethod: "cash" as const } : {}),
      idempotencyKey: newKey("rd06-post"),
    });
    if (posted.status !== "ok") throw new Error(JSON.stringify(posted));
  }
  const imported = await finance.recordImportSummary({
    reservationId: importedId,
    currency: null,
    source: "cloudbeds-xlsx",
    sourceReference: `RD06-FICTICIO-${importedId}`,
    sourceStatus: "cancelled",
    totalMinor: "30000",
    paidMinor: "10000",
    reportedBalanceMinor: "-1500",
    idempotencyKey: newKey("rd06-import"),
  });
  if (imported.status !== "ok") throw new Error(JSON.stringify(imported));
});
test.afterAll(async () => {
  await db?.end();
});

test("six finance routes remain readable, accessible and usable at laptop and narrow widths", async ({
  page,
}) => {
  await signIn(page);
  await page.goto(`/folios/reserva/${reservationId}`);
  const link = page.getByRole("form", { name: "Crear enlace de pago en USD" });
  await link.getByLabel("Monto a cobrar (USD)").fill("10");
  await link.getByRole("button", { name: "Crear enlace de pago" }).click();
  await expect(page.getByTestId("finance-result")).toContainText("Enlace de pago creado");
  checkoutUrl = (await page.getByTestId("checkout-link").getAttribute("href"))!;
  const routes: [string, string][] = [
    ["folios", `/folios?q=${encodeURIComponent(code)}`],
    ["cuenta", `/folios/reserva/${reservationId}`],
    ["tarifas", ratesUrl],
    ["reportes", "/reportes"],
    ["simulado", checkoutUrl],
    ["resultado", checkoutUrl.replace("/simulado/", "/resultado/")],
  ];
  for (const [label, route] of routes) {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(route);
    await expect(page).toHaveURL(route);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    expect((await new AxeBuilder({ page }).analyze()).violations, `${label} axe`).toEqual([]);
    await capture(page, `${label}-1366`);
    for (const width of [1440, 1024, 390, 320]) {
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
      await reflow(page);
      if (label === "cuenta" && width === 320) {
        const metadata = page
          .getByTestId("payment-attempt")
          .getByText(/· Ref\. simcs_[a-f0-9]{32}$/);
        await expect
          .poll(() => metadata.evaluate((node) => node.scrollWidth - node.clientWidth), {
            message: "The checkout reference must fit inside the payment history",
          })
          .toBe(0);
      }
      if (width === 390)
        expect(
          (await new AxeBuilder({ page }).analyze()).violations,
          `${label} narrow axe`,
        ).toEqual([]);
      if (width === 390 || width === 1440) await capture(page, `${label}-${width}`);
    }
  }
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`/folios/reserva/${reservationId}`);
  const ledger = page.getByRole("region", {
    name: "Movimientos del folio USD · historial conservado",
  });
  await ledger.focus();
  await expect(ledger).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await page.getByRole("link", { name: "Ver reserva", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(`/reservas/${reservationId}$`));
});

test("currency-separated exact amounts, unknown imported money and focused validation stay distinct", async ({
  page,
}) => {
  await signIn(page);
  await page.goto(`/folios/reserva/${reservationId}`);
  const usd = page.locator('[data-testid="folio-balance"][data-currency="USD"]');
  const crc = page.locator('[data-testid="folio-balance"][data-currency="CRC"]');
  await expect(usd).toHaveAttribute("data-minor", "9007199254740993");
  await expect(usd).toContainText("USD 90 071 992 547 409,93");
  await expect(crc).toHaveAttribute("data-minor", "-1250000");
  await expect(crc).toContainText("Crédito a favor del huésped");
  const form = page.getByRole("form", { name: "Registrar movimiento en folio USD" });
  await form.getByLabel("Monto (USD)").fill("1,999");
  await form.getByLabel("Descripción", { exact: true }).fill("Descripción conservada");
  await form.getByLabel("Motivo", { exact: true }).fill("Validación ficticia");
  await form.getByRole("button", { name: "Registrar movimiento", exact: true }).click();
  await expect(form.getByTestId("finance-outcome")).toBeFocused();
  await form.getByRole("link", { name: "Revisar el campo indicado" }).click();
  await expect(form.getByLabel("Monto (USD)")).toBeFocused();
  await expect(form.getByLabel("Descripción", { exact: true })).toHaveValue(
    "Descripción conservada",
  );
  await expect(usd).toHaveAttribute("data-minor", "9007199254740993");
  await page.goto(`/folios/reserva/${importedId}`);
  await expect(page.getByTestId("finance-status")).toHaveAttribute("data-unreconciled", "true");
  const source = page.getByTestId("import-summary");
  await expect(source).toContainText("-1500 unidades menores (moneda no indicada)");
  await expect(source).toContainText("cancelled");
  await expect(page.getByTestId("ledger-entry")).toHaveCount(0);
  await page.setViewportSize({ width: 320, height: 844 });
  await reflow(page);
  await capture(page, "evidencia-sin-moneda-320");
});

test("failed financial reads are unknown and report failures do not turn into zero", async ({
  page,
}) => {
  await signIn(page);
  try {
    await db.query(
      "revoke execute on function public.finance_reservation_summary(uuid,uuid) from authenticated",
    );
    await page.goto(`/folios/reserva/${reservationId}`);
    await expect(page.getByTestId("finance-unknown")).toContainText("Saldo desconocido");
    await expect(page.getByTestId("folio-balance")).toHaveCount(0);
    await page.goto(`/folios?q=${code}`);
    await expect(page.getByRole("table")).toContainText("Saldo desconocido");
    await capture(page, "lectura-finanzas-fallida-1366");
  } finally {
    await db.query(
      "grant execute on function public.finance_reservation_summary(uuid,uuid) to authenticated",
    );
  }
  try {
    await db.query(
      "revoke execute on function public.read_report_facts(uuid,date,date,date) from authenticated",
    );
    await page.goto("/reportes");
    await expect(
      page.getByRole("alert").filter({ hasText: "No se pudo generar el reporte" }),
    ).toBeVisible();
    await expect(page.getByTestId("occupancy")).toHaveCount(0);
    await capture(page, "reporte-fallido-1366");
  } finally {
    await db.query(
      "grant execute on function public.read_report_facts(uuid,date,date,date) to authenticated",
    );
  }
  await page.goto("/pago/resultado/referencia-inexistente-rd06");
  await expect(page.getByTestId("payment-return")).toHaveAttribute("data-state", "unknown");
  await expect(page.getByTestId("payment-return")).toContainText("Pago en verificación");
  await page.goto("/pago/simulado/referencia-inexistente-rd06");
  await expect(page.getByTestId("test-mode-banner")).toBeVisible();
  await expect(page.getByRole("alert").filter({ hasText: "Enlace no disponible" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Simular rechazo" })).toHaveCount(0);
});

test("companion coverage and unknown source date remain explicit without enabling rate writes", async ({
  page,
}) => {
  const saved = await db.query(
    "select mode,revision from public.inventory_sources where property_id=$1",
    [propertyId],
  );
  const syncHistory = await db.query(
    "select to_jsonb(run) as record from public.cloudbeds_sync_runs run where property_id=$1",
    [propertyId],
  );
  try {
    await db.query("delete from public.cloudbeds_sync_runs where property_id=$1", [propertyId]);
    await db.query(
      "insert into public.inventory_sources(property_id,mode,revision) values($1,'cloudbeds',1) on conflict(property_id) do update set mode='cloudbeds'",
      [propertyId],
    );
    await signIn(page);
    await page.goto("/reportes");
    await expect(page.getByText("Cobertura del reporte").locator("..")).toContainText(
      "Modo acompañante",
    );
    const source = page.getByRole("complementary", { name: "Contexto de inventario" });
    await expect(source).toContainText("Fecha desconocida");
    await expect(source).toContainText("Cobertura no verificada");
    await capture(page, "reportes-acompanante-1366");
    await page.goto(ratesUrl);
    await page.getByRole("button", { name: "Cotizar", exact: true }).click();
    await expect(page.getByTestId("quote-result")).toContainText(/Cloudbeds|acompañante/);
    await page.setViewportSize({ width: 320, height: 844 });
    await reflow(page);
    await capture(page, "tarifas-acompanante-320");
  } finally {
    await db.query(
      "insert into public.cloudbeds_sync_runs select * from jsonb_populate_recordset(null::public.cloudbeds_sync_runs, $1::jsonb)",
      [JSON.stringify(syncHistory.rows.map((row) => row.record))],
    );
    if (saved.rowCount)
      await db.query(
        "update public.inventory_sources set mode=$2,revision=$3 where property_id=$1",
        [propertyId, saved.rows[0].mode, saved.rows[0].revision],
      );
    else await db.query("delete from public.inventory_sources where property_id=$1", [propertyId]);
  }
});

test("guest simulation exposes expiry, declined retry and verified success without duplicate payment", async ({
  page,
}) => {
  const reference = checkoutUrl.split("/").at(-1)!;
  const saved = await db.query(
    "select expires_at from public.payment_test_checkouts where reference=$1",
    [reference],
  );
  try {
    await db.query(
      "update public.payment_test_checkouts set expires_at=now()-interval '1 minute' where reference=$1",
      [reference],
    );
    await page.goto(checkoutUrl);
    await expect(page.getByTestId("hosted-checkout")).toHaveAttribute("data-status", "expired");
    await expect(page.getByRole("button", { name: "Simular rechazo" })).toHaveCount(0);
    await capture(page, "simulado-vencido-1366");
  } finally {
    await db.query("update public.payment_test_checkouts set expires_at=$2 where reference=$1", [
      reference,
      saved.rows[0].expires_at,
    ]);
  }
  await page.goto(checkoutUrl);
  await page.getByRole("button", { name: "Simular rechazo" }).click();
  await expect(page.getByTestId("payment-return")).toHaveAttribute("data-state", "declined");
  await page.setViewportSize({ width: 390, height: 844 });
  await capture(page, "resultado-rechazado-390");
  await page.goto(checkoutUrl);
  await expect(page.getByTestId("hosted-checkout")).toHaveAttribute("data-status", "declined");
  await page.getByRole("button", { name: "Pagar con tarjeta de prueba aprobada" }).click();
  await expect(page.getByTestId("payment-return")).toHaveAttribute("data-state", "paid");
  await expect(page.getByTestId("payment-return")).toContainText("USD 10,00");
  await reflow(page);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  await capture(page, "resultado-confirmado-390");
  await page.goto(checkoutUrl);
  await expect(page.getByTestId("hosted-checkout")).toHaveAttribute("data-status", "paid");
  await expect(
    page.getByRole("button", { name: "Pagar con tarjeta de prueba aprobada" }),
  ).toHaveCount(0);
  await page.reload();
  const payments = await db.query(
    "select count(*)::int as count from public.financial_entries e join public.folios f on f.id=e.folio_id where f.reservation_id=$1 and e.source='processor' and e.kind='payment'",
    [reservationId],
  );
  expect(payments.rows[0].count).toBe(1);
});

test("partial and excess verified payments never present the requested amount as received", async ({
  page,
}) => {
  const config = readPaymentConfig(process.env);
  if (config.state !== "configured") throw new Error("Expected isolated simulated provider");
  const provider = resolvePaymentProvider(config, db) as SimulatedProvider;
  await signIn(page);
  for (const [amount, state, text] of [
    ["500", "partially_paid", "Pago parcial confirmado por el procesador"],
    ["1500", "overpaid", "Pago superior al solicitado"],
  ] as const) {
    await page.goto(`/folios/reserva/${reservationId}`);
    const form = page.getByRole("form", { name: "Crear enlace de pago en USD" });
    await form.getByLabel("Monto a cobrar (USD)").fill("10");
    await form.getByRole("button", { name: "Crear enlace de pago" }).click();
    await expect(page.getByTestId("finance-result")).toContainText("Enlace de pago creado");
    const url = (await page.getByTestId("checkout-link").last().getAttribute("href"))!;
    const ref = url.split("/").at(-1)!;
    await provider.completeHostedCheckout(ref, "approve", { amountMinor: amount });
    await page.goto(url.replace("/simulado/", "/resultado/"));
    await expect(page).toHaveURL(url.replace("/simulado/", "/resultado/"));
    await expect(
      page.getByRole("heading", { name: "Resultado del pago", exact: true }),
    ).toBeVisible();
    const result = page.getByTestId("payment-return");
    await expect(result).toBeVisible();
    await expect(result).toHaveAttribute("data-state", state);
    await expect(result).toContainText(text);
    await expect(result).not.toContainText("USD 10,00");
    await page.setViewportSize({ width: 320, height: 844 });
    await reflow(page);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await capture(page, `resultado-${state}-320`);
  }
});
