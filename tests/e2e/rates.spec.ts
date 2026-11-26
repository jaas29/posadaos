// P05 rates journeys on canonical local migrations. Fictional data only; no channel publication.
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { addDays, localToday } from "../../src/contracts/dates";

const PASSWORD = "Demo-Posada-2026";
const STANDARD = "20000000-0000-4000-8000-000000000001";
const first = addDays(localToday("America/Costa_Rica"), 200);
const code = `E${Date.now().toString(36).slice(-6).toUpperCase()}`;

async function db<T>(fn: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: process.env.POSADA_LOCAL_DB_URL });
  await client.connect();
  try {
    return await fn(client);
  } finally {
    await client.end();
  }
}

async function signIn(page: Page, email: string) {
  await page.goto("/ingresar");
  await page.getByLabel("Correo electrónico").fill(email);
  await page.getByLabel("Contraseña").fill(PASSWORD);
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page.getByTestId("staff-role")).toBeVisible();
}

const appAlert = (page: Page) => page.locator('[role="alert"]:not(#__next-route-announcer__)');

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  const ok = await db(
    async (c) =>
      (await c.query("select to_regclass('public.rate_plans') is not null as ok")).rows[0].ok,
  );
  test.skip(!ok, "Las migraciones canónicas de tarifas (P05) no están aplicadas en este slot.");
});

let planUrl = "";

test("owner creates a plan with explicit currency and charges", async ({ page }) => {
  await signIn(page, "propietaria@demo-volcan.test");
  await page.goto("/tarifas?nuevo=1");
  await expect(
    page.getByRole("heading", { name: "Tarifas y restricciones", exact: true }),
  ).toBeVisible();
  const form = page.getByRole("form", { name: /Crear plan/ });
  await form.getByLabel("Código del plan").fill(code);
  await form.getByLabel("Nombre del plan").fill(`Plan E2E ${code} (ficticio)`);
  await form.getByLabel("Moneda (ISO)").fill("USD");
  await form.getByLabel("Impuestos y cargos").selectOption("configured");
  await form.getByLabel("Nombre del componente 1").fill("Impuesto ficticio");
  await form.getByLabel("Valor del componente 1").fill("13");
  await form.getByLabel("Motivo").fill("Plan de prueba ficticio");
  await form.getByRole("button", { name: "Crear plan" }).click();
  await expect(page.getByText("Plan creado")).toBeVisible();
  const id = await db(
    async (c) =>
      (await c.query("select id from public.rate_plans where code = $1", [code])).rows[0].id,
  );
  planUrl = `/tarifas?plan=${id}&tipo=${STANDARD}&desde=${first}`;
});

test("owner sets dated rates; the grid and quote reflect them; restrictions explain the block", async ({
  page,
}) => {
  await signIn(page, "propietaria@demo-volcan.test");
  await page.goto(planUrl);
  await expect(page.getByTestId("plan-revision")).toHaveText("1");
  await expect(page.getByTestId(`rate-${first}`)).toHaveText("Sin tarifa");

  const change = page.getByRole("form", { name: "Cambiar tarifas y restricciones" });
  await change.getByLabel("Tarifa por noche (USD)").fill("95.50");
  await change.getByLabel("Motivo del cambio").fill("Temporada ficticia");
  await change.getByRole("button", { name: "Guardar cambio" }).click();
  await expect(page.getByText("Cambio guardado")).toBeVisible();
  await page.goto(planUrl);
  await expect(page.getByTestId(`rate-${first}`)).toContainText("95,50");
  await expect(page.getByTestId("plan-revision")).toHaveText("2");

  await page.getByLabel("Llegada", { exact: true }).fill(first);
  await page.getByLabel("Salida", { exact: true }).fill(addDays(first, 2));
  await page.getByRole("button", { name: "Cotizar" }).click();
  // 2 × 95.50 + 13 % per night (12.415 → 12.42 rounded half up) × 2 = 215.84
  await expect(page.getByTestId("quote-total")).toContainText("215,84");
  await expect(page.getByTestId("quote-result")).toContainText("no reserva inventario");

  await page.goto("/reservas/nueva");
  // Quote controls depend on this client form; do not fill the streamed pre-hydration DOM.
  await expect(page.locator('form[data-workspace-ready="true"]')).toBeVisible();
  await page.getByLabel("Llegada", { exact: true }).fill(first);
  await page.getByLabel("Salida", { exact: true }).fill(addDays(first, 2));
  await page
    .getByLabel("Plan de tarifas")
    .selectOption(new URL(planUrl, "http://local").searchParams.get("plan")!);
  await expect(page.getByLabel("Llegada", { exact: true })).toHaveValue(first);
  await expect(page.getByLabel("Salida", { exact: true })).toHaveValue(addDays(first, 2));
  await page.getByRole("button", { name: "Cotizar y revisar total" }).click();
  await expect(page.getByText(/Total aceptado:/)).toContainText("215,84");
  await page.getByLabel("Acepto este total para esta habitación.").check();
  await page.getByLabel("Nombre completo").fill("Huésped Ficticio Acepta Tarifa");
  await page.getByRole("button", { name: "Crear reserva" }).click();
  await expect(page).toHaveURL(/\/reservas\/[0-9a-f-]+/);
  const reservationId = page.url().split("/").at(-1)!.split("?")[0]!;
  const accepted = await db(async (c) =>
    c.query(
      `select currency, total_minor::text as total_minor, reservation_revision
         from public.stay_price_snapshots where reservation_id=$1`,
      [reservationId],
    ),
  );
  expect(accepted.rows).toEqual([
    { currency: "USD", total_minor: "21584", reservation_revision: 1 },
  ]);

  await page.goto(planUrl);
  const second = page.getByRole("form", { name: "Cambiar tarifas y restricciones" });
  await second.getByLabel("Primera noche").fill(addDays(first, 1));
  await second.getByLabel("Última noche (incluida)").fill(addDays(first, 1));
  await second.getByLabel("Cerrado a la venta").selectOption("si");
  await second.getByLabel("Motivo del cambio").fill("Cierre ficticio");
  await second.getByRole("button", { name: "Guardar cambio" }).click();
  await expect(page.getByText("Cambio guardado")).toBeVisible();
  await page.getByRole("button", { name: "Cotizar" }).click();
  await expect(page.getByTestId("quote-result")).toContainText("está cerrada a la venta");
  await page.goto(planUrl);
  await expect(page.getByTestId("rate-history")).toContainText("Cierre ficticio");
});

test("a stale rate edit is rejected with the current revision and keeps the typed values", async ({
  browser,
}) => {
  const a = await browser.newPage();
  const b = await browser.newPage();
  await signIn(a, "propietaria@demo-volcan.test");
  await signIn(b, "propietaria@demo-volcan.test");
  await a.goto(planUrl);
  await b.goto(planUrl);
  const formB = b.getByRole("form", { name: "Cambiar tarifas y restricciones" });
  await formB.getByLabel("Tarifa por noche (USD)").fill("80");
  await formB.getByLabel("Motivo del cambio").fill("Primero en guardar");
  await formB.getByRole("button", { name: "Guardar cambio" }).click();
  await expect(b.getByText("Cambio guardado")).toBeVisible();

  const formA = a.getByRole("form", { name: "Cambiar tarifas y restricciones" });
  await formA.getByLabel("Tarifa por noche (USD)").fill("70");
  await formA.getByLabel("Motivo del cambio").fill("Edición desactualizada");
  await formA.getByRole("button", { name: "Guardar cambio" }).click();
  await expect(appAlert(a)).toContainText("Las tarifas cambiaron mientras editaba");
  await expect(formA.getByLabel("Tarifa por noche (USD)")).toHaveValue("70");
  await a.goto(planUrl);
  await expect(a.getByTestId(`rate-${first}`)).toContainText("80,00");
});

test("reception can quote but cannot change rates", async ({ page }) => {
  await signIn(page, "recepcion@demo-volcan.test");
  await page.goto(planUrl);
  await expect(page.getByRole("button", { name: "Cotizar" })).toBeVisible();
  await expect(page.getByRole("form", { name: "Cambiar tarifas y restricciones" })).toHaveCount(0);
  await expect(page.getByText("Solo el personal con permiso de gestión de tarifas")).toBeVisible();
});
