import { mkdirSync } from "node:fs";
import { expect, test, type TestInfo } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { addDays, localToday } from "../../src/contracts/dates";

const evidence = "docs/design/redesign-2026-11-15/implementation/RD03";
const guest = "María Fernanda Rodríguez Villalobos — Registro ficticio RD03";

// Global setup runs once. Each attempt needs its own inventory dates.
function recordsDate(testInfo: TestInfo, offset: number) {
  const attempt = testInfo.repeatEachIndex * (testInfo.project.retries + 1) + testInfo.retry;
  return addDays(localToday("America/Costa_Rica"), 1450 + attempt * 8 + offset);
}

test("reservation controls wait for browser hydration", async ({ page }) => {
  await page.goto("/ingresar");
  await page.getByLabel("Correo electrónico").fill("recepcion@demo-volcan.test");
  await page.getByLabel("Contraseña").fill("Demo-Posada-2026");
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page).toHaveURL(/\/hoy/);

  let releaseScripts!: () => void;
  const scripts = new Promise<void>((resolve) => {
    releaseScripts = resolve;
  });
  await page.route("**/_next/static/**/*.js", async (route) => {
    await scripts;
    await route.continue();
  });
  const arrival = page.getByLabel("Llegada");
  const submit = page.getByRole("button", { name: "Crear reserva" });
  try {
    await page.goto("/reservas/nueva", { waitUntil: "commit" });
    await expect(arrival).toBeVisible();
    await expect(arrival).toBeDisabled();
    await expect(submit).toBeDisabled();
  } finally {
    releaseScripts();
  }
  await expect(arrival).toBeEnabled();
  await expect(submit).toBeEnabled();
  const date = addDays(localToday("America/Costa_Rica"), 89);
  await arrival.fill(date);
  await expect(page.getByRole("complementary", { name: "Revisión de la reserva" })).toContainText(
    date,
  );
});

test("reservation and guest records retain complete routes, keyboard actions and narrow reflow", async ({
  page,
}, testInfo) => {
  test.setTimeout(120_000);
  mkdirSync(evidence, { recursive: true });
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/ingresar");
  await page.getByLabel("Correo electrónico").fill("recepcion@demo-volcan.test");
  await page.getByLabel("Contraseña").fill("Demo-Posada-2026");
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page).toHaveURL(/\/hoy/);
  await page.goto("/reservas/nueva");
  const arrival = recordsDate(testInfo, 0);
  await page.getByLabel("Llegada").fill(arrival);
  await page.getByLabel("Salida").fill(addDays(arrival, 3));
  await page.getByLabel("Nombre completo").fill(guest);
  await page.getByRole("button", { name: "Crear reserva" }).click();
  await expect(page.getByText(/Reserva R-\d{6} creada\./)).toBeVisible();
  const reservation = new URL(page.url()).pathname;
  const code = (await page.getByTestId("reservation-code").textContent())!.replace("Reserva ", "");
  const guestPath = await page
    .getByRole("link", { name: "Ver ficha e historial del huésped" })
    .getAttribute("href");
  expect(guestPath).toBeTruthy();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(guest);
  await expect(page.getByRole("link", { name: "Registrar entrada", exact: true })).toBeVisible();
  // Local reservation records defer balances to the authorized folio page, without a guessed zero.
  await expect(page.getByRole("complementary", { name: "Precio y origen" })).toContainText(
    "Ver folios y saldo",
  );

  const routes = [
    ["reservation", reservation],
    ["change", `${reservation}/modificar`],
    ["assign", `${reservation}/asignar`],
    ["stay", `${reservation}/estadia`],
    ["cancel", `${reservation}/cancelar`],
    ["new-reservation", "/reservas/nueva"],
    ["reservations", `/reservas?q=${code}`],
    ["guest", guestPath!],
    ["edit-guest", `${guestPath}/editar`],
    ["new-guest", "/huespedes/nuevo"],
    ["guests", "/huespedes?q=Rodríguez"],
  ];
  for (const [name, route] of routes) {
    await page.goto(route!);
    await expect(page.locator("main h1")).toBeVisible();
    expect((await new AxeBuilder({ page }).include("main").analyze()).violations, name).toEqual([]);
    await page.screenshot({ path: `${evidence}/after-${name}-1366.png`, fullPage: true });
    for (const width of [1024, 390, 320]) {
      await page.setViewportSize({ width, height: 900 });
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth), {
          message: `${name} at ${width}px`,
        })
        .toBeLessThanOrEqual(width);
    }
    await page.screenshot({ path: `${evidence}/after-${name}-320.png`, fullPage: true });
    await page.setViewportSize({ width: 1366, height: 768 });
  }
  // Native read-only preview: keyboard open, focus within dialog, Escape and return.
  await page.goto(`/reservas?q=${code}`);
  const preview = page.getByRole("button", { name: /Vista rápida/ });
  await expect(preview).toBeEnabled();
  await preview.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByRole("dialog").locator("input, select, textarea")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(preview).toBeFocused();

  await page.goto(`${guestPath}/editar`);
  await page.getByLabel("Teléfono").fill("+506 0000 9876");
  await expect(
    page.getByRole("region", { name: "Revisión de los datos del huésped" }),
  ).toContainText("+506 0000 9876");
  await page.getByRole("button", { name: "Guardar cambios" }).click();
  await expect(page.getByLabel("Teléfono")).toHaveValue("+506 0000 9876");
  await expect(page.getByLabel("Motivo del cambio")).toBeFocused();

  await page.goto(reservation);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole("link", { name: "Huésped", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/#huesped$/);
  await page.screenshot({
    path: `${evidence}/after-reservation-1440-reduced-motion.png`,
    fullPage: true,
  });
});

test("price review rejects a stale quote and retains the guest before accepting the refreshed total", async ({
  page,
}, testInfo) => {
  const { createDatabaseRateRepository, createRateService } =
    await import("../../src/modules/rates");
  const { signedIn, USERS, TYPES, newKey, adminDb } = await import("../integration/helpers");
  const owner = await signedIn(USERS.owner);
  const rates = createRateService({
    actor: owner.actor,
    repository: createDatabaseRateRepository(owner.client, { propertyIsFixture: true }),
    roomTypes: [{ id: TYPES.standard, name: "Estándar", maxOccupancy: 2 }],
  });
  const from = recordsDate(testInfo, 4);
  const to = addDays(from, 2);
  const configured = await rates.configurePlan({
    idempotencyKey: newKey("rd03-plan"),
    reason: "Revisión de precio ficticia RD03",
    code: `RD03${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
    name: "Plan ficticio RD03",
    currency: "USD",
    chargesStatus: "configured",
    stayLengthBasis: "arrival_night",
    charges: [],
  });
  if (configured.status !== "ok") throw Error(JSON.stringify(configured));
  const changed = await rates.changeRates({
    ratePlanId: configured.data.ratePlanId,
    roomTypeId: TYPES.standard,
    from,
    to,
    expectedRevision: configured.data.revision,
    idempotencyKey: newKey("rd03-rate"),
    reason: "Tarifa ficticia inicial",
    patch: { amountMinor: "10000" },
  });
  if (changed.status !== "ok") throw Error(JSON.stringify(changed));
  await page.goto("/ingresar");
  await page.getByLabel("Correo electrónico").fill(USERS.reception);
  await page.getByLabel("Contraseña").fill("Demo-Posada-2026");
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page).toHaveURL(/\/hoy/);
  await page.goto("/reservas/nueva");
  await page.getByLabel("Llegada").fill(from);
  await page.getByLabel("Salida").fill(to);
  await page.getByLabel("Plan de tarifas").selectOption(configured.data.ratePlanId);
  await page.getByLabel("Nombre completo").fill("Precio revisado ficticio RD03");
  await expect(page.getByLabel("Llegada")).toHaveValue(from);
  await expect(page.getByLabel("Salida")).toHaveValue(to);
  await page.getByRole("button", { name: "Cotizar y revisar total" }).click();
  await expect(page.getByText(/Total aceptado:/)).toContainText("200,00");
  await page.getByLabel("Acepto este total para esta habitación.").check();
  const updated = await rates.changeRates({
    ratePlanId: configured.data.ratePlanId,
    roomTypeId: TYPES.standard,
    from,
    to,
    expectedRevision: changed.data.revision,
    idempotencyKey: newKey("rd03-rate-stale"),
    reason: "Cambio ficticio durante revisión",
    patch: { amountMinor: "11000" },
  });
  if (updated.status !== "ok") throw Error(JSON.stringify(updated));
  await page.getByRole("button", { name: "Crear reserva", exact: true }).click();
  await expect(page.getByTestId("form-outcome")).toContainText(/tarifa|precio|cotiz/i);
  await expect(page.getByLabel("Nombre completo")).toHaveValue("Precio revisado ficticio RD03");
  await expect(page.getByLabel("Llegada")).toHaveValue(from);
  await expect(page.getByLabel("Resultado del formulario", { exact: true })).toBeFocused();
  expect((await new AxeBuilder({ page }).include("main").analyze()).violations).toEqual([]);
  await page.screenshot({ path: `${evidence}/after-stale-quote-1366.png`, fullPage: true });
  await page.getByRole("button", { name: "Cotizar y revisar total" }).click();
  await expect(page.getByText(/Total aceptado:/)).toContainText("220,00");
  await page.getByLabel("Acepto este total para esta habitación.").check();
  await page.getByRole("button", { name: "Crear reserva", exact: true }).click();
  await expect(page).toHaveURL(/\/reservas\/[0-9a-f-]+/);
  const id = new URL(page.url()).pathname.split("/")[2]!;
  const db = adminDb();
  try {
    const saved = await db.query(
      "select total_minor::text amount from public.stay_price_snapshots where reservation_id=$1",
      [id],
    );
    expect(saved.rows).toEqual([{ amount: "22000" }]);
  } finally {
    await db.end();
  }
  // The full record remains property scoped even when its URL is known.
  if (await page.locator(".staff-mobile-menu > summary").isVisible())
    await page.locator(".staff-mobile-menu > summary").click();
  await page.getByRole("button", { name: "Salir" }).click();
  await page.getByLabel("Correo electrónico").fill(USERS.otherReception);
  await page.getByLabel("Contraseña").fill("Demo-Posada-2026");
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page).toHaveURL(/\/hoy/);
  await page.goto(`/reservas/${id}`);
  await expect(page.getByRole("alert").filter({ hasText: "Reserva no disponible" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Precio revisado ficticio RD03" })).toHaveCount(0);
  await page.screenshot({ path: `${evidence}/after-property-denied-1366.png`, fullPage: true });
});

test("the existing API mirror exposes unknown freshness and refuses an independent reservation", async ({
  page,
}) => {
  const { signedIn, adminDb, USERS, VOLCAN } = await import("../integration/helpers");
  const { readInventorySource } = await import("../../src/modules/cloudbeds/source");
  const owner = await signedIn(USERS.owner);
  const source = await readInventorySource(owner.client, VOLCAN);
  if (source.status !== "ok") throw Error(JSON.stringify(source));
  const switched = await owner.client.rpc("set_inventory_source", {
    p_property_id: VOLCAN,
    p_mode: "cloudbeds",
    p_expected_revision: source.data.revision,
    p_reason: "Prueba ficticia RD03 de modo acompañante API",
    p_reconciled: true,
  });
  expect(switched.error).toBeNull();
  const db = adminDb();
  const syncHistory = await db.query(
    "select to_jsonb(run) as record from public.cloudbeds_sync_runs run where property_id=$1",
    [VOLCAN],
  );
  try {
    await db.query("delete from public.cloudbeds_sync_runs where property_id=$1", [VOLCAN]);
    await page.goto("/ingresar");
    await page.getByLabel("Correo electrónico").fill(USERS.reception);
    await page.getByLabel("Contraseña").fill("Demo-Posada-2026");
    await page.getByRole("button", { name: "Ingresar" }).click();
    await expect(page).toHaveURL(/\/hoy/);
    await page.goto("/reservas");
    await expect(
      page.getByRole("main").getByRole("link", { name: "Nueva reserva", exact: true }),
    ).toHaveCount(0);
    await page.goto("/reservas/nueva");
    await expect(page.getByText("Inventario de Cloudbeds · Copia API")).toBeVisible();
    await expect(page.getByText("Última lectura correcta: Fecha desconocida")).toBeVisible();
    await expect(page.getByText("Cobertura no verificada")).toBeVisible();
    await page.getByLabel("Nombre completo").fill("Reserva rechazada ficticia RD03");
    await page.getByRole("button", { name: "Crear reserva", exact: true }).click();
    await expect(page.getByTestId("form-outcome")).toContainText(
      "Cloudbeds es la fuente de inventario",
    );
    await expect(page.getByLabel("Nombre completo")).toHaveValue("Reserva rechazada ficticia RD03");
    await page.setViewportSize({ width: 390, height: 844 });
    await page.screenshot({ path: `${evidence}/after-companion-refusal-390.png`, fullPage: true });
  } finally {
    await db.query(
      "insert into public.cloudbeds_sync_runs select * from jsonb_populate_recordset(null::public.cloudbeds_sync_runs, $1::jsonb)",
      [JSON.stringify(syncHistory.rows.map((row) => row.record))],
    );
    const current = await readInventorySource(owner.client, VOLCAN);
    if (current.status !== "ok") throw Error(JSON.stringify(current));
    const restored = await owner.client.rpc("set_inventory_source", {
      p_property_id: VOLCAN,
      p_mode: "posadaos",
      p_expected_revision: current.data.revision,
      p_reason: "Restaurar operación ficticia RD03",
      p_reconciled: true,
    });
    expect(restored.error).toBeNull();
    await db.end();
  }
});
