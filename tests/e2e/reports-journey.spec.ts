// P17 browser journey: owner dashboard with date filters and CSV download; reception is
// denied. Fictional facts are written directly to the local disposable database.
import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";

const PASSWORD = "Demo-Posada-2026";
const VOLCAN = "10000000-0000-4000-8000-000000000001";
const OWNER_ID = "40000000-0000-4000-8000-000000000001";
const STD = "20000000-0000-4000-8000-000000000001";
const FAM = "20000000-0000-4000-8000-000000000002";
const R101 = "30000000-0000-4000-8000-000000000001";
const C1 = "30000000-0000-4000-8000-000000000004";
const CODES = ["E2E-RPT-USD", "E2E-RPT-CRC"];

let db: pg.Pool;

async function seedStay(
  code: string,
  source: string,
  currency: string,
  type: string,
  room: string,
  arrival: string,
  departure: string,
  nightly: [string, string][],
) {
  const guest = await db.query<{ id: string }>(
    `insert into public.guests(property_id, full_name) values($1, $2) returning id`,
    [VOLCAN, `Huésped ficticio ${code}`],
  );
  const res = await db.query<{ id: string }>(
    `insert into public.reservations(property_id, code, status, source, primary_guest_id, currency,
       idempotency_key, request_hash, created_by)
     values($1, $2, 'confirmed', $3, $4, $5, $6, 'h', $7) returning id`,
    [VOLCAN, code, source, guest.rows[0]!.id, currency, `fixture-${code}`, OWNER_ID],
  );
  const reservationId = res.rows[0]!.id;
  const item = await db.query<{ id: string }>(
    `insert into public.stay_items(property_id, reservation_id, room_type_id, arrival, departure, adults)
     values($1, $2, $3, $4, $5, 2) returning id`,
    [VOLCAN, reservationId, type, arrival, departure],
  );
  const itemId = item.rows[0]!.id;
  await db.query(
    `insert into public.room_assignments(property_id, stay_item_id, room_id, nights, created_by)
     values($1, $2, $3, daterange($4::date, $5::date, '[)'), $6)`,
    [VOLCAN, itemId, room, arrival, departure, OWNER_ID],
  );
  await db.query(
    `insert into public.stay_price_snapshots(property_id, reservation_id, stay_item_id, reservation_revision,
       rate_plan_id, rate_plan_revision, currency, total_minor, snapshot, accepted_by)
     values($1, $2, $3, 1, gen_random_uuid(), 1, $4, 0, $5, $6)`,
    [
      VOLCAN,
      reservationId,
      itemId,
      currency,
      { nightly: nightly.map(([date, room_minor]) => ({ date, room_minor })) },
      OWNER_ID,
    ],
  );
}

async function cleanup() {
  await db.query(
    `truncate public.stay_price_snapshots, public.room_assignments, public.stay_items, public.reservations,
       public.guests cascade`,
  );
}

test.beforeAll(async () => {
  db = new pg.Pool({ connectionString: process.env.POSADA_LOCAL_DB_URL, max: 1 });
  await cleanup();
  // Nights 2026-04-01 and 04-02 (6 active rooms → 12 available).
  // USD: 101 two nights at 100.00 → 200.00. CRC: C1 one night at ₡30 000,00.
  await seedStay("E2E-RPT-USD", "direct", "USD", STD, R101, "2026-04-01", "2026-04-03", [
    ["2026-04-01", "10000"],
    ["2026-04-02", "10000"],
  ]);
  await seedStay("E2E-RPT-CRC", "expedia", "CRC", FAM, C1, "2026-04-01", "2026-04-02", [
    ["2026-04-01", "3000000"],
  ]);
});
test.afterAll(async () => {
  await cleanup();
  await db?.end();
});

async function signIn(page: Page, email: string) {
  await page.goto("/ingresar");
  await page.getByLabel("Correo electrónico").fill(email);
  await page.getByLabel("Contraseña").fill(PASSWORD);
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page).toHaveURL(/\/hoy/);
}

test.describe.configure({ mode: "serial" });

test("owner filters the report by date and downloads the CSV", async ({ page }) => {
  await signIn(page, "propietaria@demo-volcan.test");
  await page
    .getByRole("navigation", { name: "Principal" })
    .getByRole("link", { name: "Reportes" })
    .click();
  await expect(page.getByRole("heading", { name: "Reportes", level: 1 })).toBeVisible();

  await page.getByLabel("Desde").fill("2026-04-01");
  await page.getByLabel("Hasta (inclusive)").fill("2026-04-02");
  await page.getByLabel("Fecha operativa").fill("2026-04-01");
  await page.getByRole("button", { name: "Aplicar" }).click();
  await expect(page).toHaveURL(/desde=2026-04-01&hasta=2026-04-02&fecha=2026-04-01/);

  // Sold 3 of 12 available room-nights.
  await expect(page.getByTestId("occupancy")).toHaveText("25,00 %");
  await expect(page.getByTestId("sold-nights")).toHaveText("3");
  await expect(page.getByTestId("available-nights")).toHaveText("12");
  const usd = page.getByTestId("revenue-table").locator('tr[data-currency="USD"]');
  await expect(usd).toContainText("USD 200,00"); // revenue
  await expect(usd).toContainText("USD 16,67"); // RevPAR 20000/12 = 1666.67 → 1667
  const crc = page.getByTestId("revenue-table").locator('tr[data-currency="CRC"]');
  await expect(crc).toContainText("30 000,00");
  await expect(page.getByTestId("arrivals")).toHaveText("2 / 2");
  await expect(
    page.getByTestId("sources-table").locator('tr[data-source="expedia"]'),
  ).toContainText("1");
  // No folios exist: balances are unknown, never zero.
  await expect(page.getByTestId("unknown-balances")).toContainText("2 reservas");
  await expect(
    page
      .getByTestId("reservations-table")
      .locator('tr[data-code="E2E-RPT-USD"]')
      .getByTestId("balance"),
  ).toHaveText("desconocido");

  const downloadPromise = page.waitForEvent("download");
  await page.getByRole("link", { name: "Descargar Métricas (CSV)" }).click();
  const download = await downloadPromise;
  expect(download.suggestedFilename()).toBe(
    "reporte-metricas-demo-volcan-local-posadaos-2026-04-01-a-2026-04-02.csv",
  );
  const csv = (await readFile((await download.path())!, "utf8")).replace(/^﻿/, "");
  const lines = csv.split("\r\n");
  expect(lines[0]).toBe(
    "seccion,metrica,moneda,valor,unidades_menores,unidad,cobertura,fuente_inventario",
  );
  expect(lines).toContain(
    "ocupacion,ocupacion,,25.00,,porcentaje,registros_locales_sin_espejo_cloudbeds,posadaos",
  );
  expect(lines).toContain(
    "ingresos,ingreso_habitacion,USD,200.00,20000,moneda,registros_locales_sin_espejo_cloudbeds,posadaos",
  );
  expect(lines).toContain(
    "ingresos,revpar,USD,16.67,1667,moneda,registros_locales_sin_espejo_cloudbeds,posadaos",
  );
  expect(lines).toContain(
    "ingresos,ingreso_habitacion,CRC,30000.00,3000000,moneda,registros_locales_sin_espejo_cloudbeds,posadaos",
  );
  expect(lines).toContain(
    "saldos,reservas_saldo_desconocido,,2,,reservas,registros_locales_sin_espejo_cloudbeds,posadaos",
  );

  const reservations = page.waitForEvent("download");
  await page.getByRole("link", { name: "Descargar Reservas (CSV)" }).click();
  const body = await readFile((await (await reservations).path())!, "utf8");
  for (const code of CODES) expect(body).toContain(code);
});

test("reception has no report link and is denied on the page and export", async ({ page }) => {
  await signIn(page, "recepcion@demo-volcan.test");
  await expect(
    page.getByRole("navigation", { name: "Principal" }).getByRole("link", { name: "Reportes" }),
  ).toHaveCount(0);
  await page.goto("/reportes");
  await expect(page.getByRole("alert").filter({ hasText: "Su rol" })).toContainText(
    "no tiene acceso a los reportes",
  );
  const response = await page.request.get(
    "/reportes/exportar?tipo=metricas&desde=2026-04-01&hasta=2026-04-02&fecha=2026-04-01",
  );
  expect(response.status()).toBe(403);
});
