import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import {
  assertLocal,
  signedIn,
  USERS,
  newKey,
  stay,
  TYPES,
  futureNight,
} from "../integration/helpers";
import { addDays } from "../../src/contracts/dates";
import { createFinanceService } from "../../src/modules/finance";

const proof = "docs/design/redesign-2026-11-15/implementation/RD09";
const propertyId = "10000000-0000-4000-8000-000000000001";
const routes = ["", "habitaciones", "asistente", "personal", "canales", "nueva-propiedad"];
test.describe.configure({ mode: "serial" });
test.setTimeout(180_000);

async function login(page: Page, email = "propietaria@demo-volcan.test") {
  await page.goto("/ingresar");
  await page.getByLabel("Correo electrónico").fill(email);
  await page.getByLabel("Contraseña").fill("Demo-Posada-2026");
  await page.getByRole("button", { name: "Ingresar", exact: true }).click();
  await expect(page).toHaveURL(/\/hoy/);
}
async function capture(page: Page, name: string) {
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByText("Cargando…", { exact: true })).toHaveCount(0);
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  await page.screenshot({ path: `${proof}/${name}.png`, fullPage: true });
}
async function fits(page: Page) {
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}
async function database() {
  const url = process.env.POSADA_LOCAL_DB_URL!;
  assertLocal(url);
  const db = new pg.Client({ connectionString: url });
  await db.connect();
  return db;
}

test("all six settings routes: flat records, keyboard disclosures, axe and responsive reflow", async ({
  page,
}) => {
  await login(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  for (const route of routes) {
    const label = route || "perfil";
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(`/configuracion${route ? `/${route}` : ""}`);
    await expect(page.getByRole("heading", { level: 1, name: "Configuración" })).toBeVisible();
    await expect(
      page
        .getByRole("navigation", { name: "Secciones de configuración" })
        .locator('a[aria-current="page"]'),
    ).toHaveCount(1);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await capture(page, `${label}-1366`);
    for (const [width, height] of [
      [1440, 900],
      [1024, 768],
      [390, 844],
      [320, 800],
    ] as const) {
      await page.setViewportSize({ width, height });
      await fits(page);
      await capture(page, `${label}-${width}`);
    }
  }
  await page.goto("/configuracion");
  const edit = page.getByText("Editar perfil", { exact: true });
  await edit.scrollIntoViewIfNeeded();
  await edit.press("Enter");
  await expect(page.getByTestId("profile-form")).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Nombre de la propiedad", { exact: true })).toBeFocused();
  await page.getByLabel("Nombre de la propiedad", { exact: true }).fill("");
  await page.getByRole("button", { name: "Guardar perfil", exact: true }).click();
  await expect(page.getByTestId("config-outcome")).toBeFocused();
  await expect(page.getByLabel("Nombre de la propiedad", { exact: true })).toHaveValue("");
  await page.getByRole("link", { name: "Revisar el campo indicado" }).click();
  await expect(page.getByLabel("Nombre de la propiedad", { exact: true })).toBeFocused();
  await capture(page, "perfil-invalid-retained-320");
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test("invalid currency, duplicate room and facts retain entered values without false success", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await login(page);
  await page.goto("/configuracion");
  const currency = page.getByTestId("currency-form");
  await currency.getByLabel("Código de moneda (ISO)").fill("XX");
  await currency.getByRole("button", { name: "Habilitar moneda" }).click();
  await expect(currency.getByTestId("config-outcome")).toBeVisible();
  await expect(currency.getByLabel("Código de moneda (ISO)")).toHaveValue("XX");
  await capture(page, "currency-invalid-1366");
  await page.goto("/configuracion/habitaciones");
  const first = page.getByRole("table").first();
  const existingCode = await first.locator("tbody tr td").first().innerText();
  const room = page.locator('[data-testid^="room-new-"]').first();
  await room.getByLabel("Número", { exact: true }).fill(existingCode);
  await room
    .getByLabel("Nombre", { exact: true })
    .fill("Habitación ficticia duplicada de María Fernanda Rodríguez Villalobos");
  await room.getByRole("button", { name: "Agregar habitación" }).click();
  await expect(room.getByTestId("config-outcome")).toBeVisible();
  await expect(room.getByLabel("Número", { exact: true })).toHaveValue(existingCode);
  await capture(page, "room-duplicate-1366");
  await page.goto("/configuracion/asistente");
  await expect(page.getByText("Demostración determinista · sin inferencia pagada")).toBeVisible();
  const fact = page.getByTestId("fact-new");
  await fact
    .getByLabel("Título", { exact: true })
    .fill("Política ficticia de familias con nombres largos");
  await fact.getByRole("button", { name: "Agregar dato" }).click();
  await expect(fact.getByTestId("config-outcome")).toBeVisible();
  await expect(fact.getByLabel("Título", { exact: true })).toHaveValue(
    "Política ficticia de familias con nombres largos",
  );
  await capture(page, "fact-invalid-1366");
});

test("failed configuration and source reads stay explicit; mirror date and coverage stay unknown", async ({
  page,
}) => {
  const db = await database();
  await page.setViewportSize({ width: 1366, height: 768 });
  await login(page);
  try {
    await db.query("revoke select on public.rooms from authenticated");
    await page.goto("/configuracion/habitaciones");
    await expect(
      page.getByText("No se pudieron cargar las habitaciones. Recargue la página."),
    ).toBeVisible();
    await capture(page, "rooms-read-failed-1366");
  } finally {
    await db.query("grant select on public.rooms to authenticated");
  }
  try {
    await db.query(
      "revoke execute on function public.read_inventory_source(uuid) from authenticated",
    );
    await page.goto("/configuracion");
    await expect(page.getByRole("complementary", { name: "Contexto de inventario" })).toContainText(
      "Fuente no disponible",
    );
    await capture(page, "source-read-failed-1366");
  } finally {
    await db.query("grant execute on function public.read_inventory_source(uuid) to authenticated");
  }
  const previous = await db.query(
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
    await page.goto("/configuracion");
    const source = page.getByRole("complementary", { name: "Contexto de inventario" });
    await expect(source).toContainText("Fecha desconocida");
    await expect(source).toContainText("Cobertura no verificada");
    await capture(page, "source-mirror-unknown-1366");
  } finally {
    await db.query(
      "insert into public.cloudbeds_sync_runs select * from jsonb_populate_recordset(null::public.cloudbeds_sync_runs, $1::jsonb)",
      [JSON.stringify(syncHistory.rows.map((row) => row.record))],
    );
    if (previous.rows[0])
      await db.query(
        "update public.inventory_sources set mode=$2,revision=$3 where property_id=$1",
        [propertyId, previous.rows[0].mode, previous.rows[0].revision],
      );
    else await db.query("delete from public.inventory_sources where property_id=$1", [propertyId]);
    await db.end();
  }
});

test("retired rooms, unknown hotel facts and currency history remain factual", async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  const owner = await signedIn(USERS.owner);
  const arrival = futureNight(owner.actor, 1200);
  const booking = await owner.service.createReservation({
    idempotencyKey: newKey("rd09-history"),
    source: "phone",
    guest: { fullName: "María Fernanda Rodríguez Villalobos de la Cruz (ficticia)" },
    items: [stay(TYPES.standard, arrival, addDays(arrival, 2))],
  });
  if (booking.status !== "ok") throw new Error(JSON.stringify(booking));
  const finance = createFinanceService(owner.client, owner.actor);
  const folio = await finance.openFolio({
    reservationId: booking.data.reservationId,
    currency: "USD",
    idempotencyKey: newKey("rd09-folio"),
  });
  if (folio.status !== "ok") throw new Error(JSON.stringify(folio));
  for (const [kind, amountMinor] of [
    ["charge", "9007199254740993"],
    ["payment", "9007199254740994"],
  ] as const) {
    const entry = await finance.postEntry({
      folioId: folio.data.folioId,
      currency: "USD",
      amountMinor,
      kind,
      description: "Historial ficticio RD09",
      reason: "Prueba de protección de moneda",
      ...(kind === "payment" ? { paymentMethod: "cash" as const } : {}),
      idempotencyKey: newKey("rd09-entry"),
    });
    expect(entry.status).toBe("ok");
  }
  const db = await database();
  const settings = (
    await db.query(
      "select hotel_facts, fixture_provider from public.assistant_settings where property_id=$1",
      [propertyId],
    )
  ).rows[0];
  const property = (await db.query("select name from public.properties where id=$1", [propertyId]))
    .rows[0];
  const room = (
    await db.query("select id,active from public.rooms where property_id=$1 and code='103'", [
      propertyId,
    ])
  ).rows[0];
  try {
    await login(page);
    await page.goto("/configuracion");
    const currency = page.getByTestId("currency-form");
    await currency.getByLabel("Código de moneda (ISO)").fill("USD");
    await currency.getByLabel("Decimales", { exact: true }).selectOption("0");
    await currency.getByRole("button", { name: "Habilitar moneda" }).click();
    await expect(currency.getByTestId("config-outcome")).toContainText(
      "no se puede quitar ni cambiar sus decimales",
    );
    expect(
      (
        await db.query(
          "select minor_unit_scale from public.finance_currencies where property_id=$1 and currency='USD'",
          [propertyId],
        )
      ).rows[0].minor_unit_scale,
    ).toBe(2);
    expect(
      (
        await db.query(
          "select amount_minor::text, currency from public.financial_entries where folio_id=$1 order by amount_minor",
          [folio.data.folioId],
        )
      ).rows,
    ).toEqual([
      { amount_minor: "-9007199254740994", currency: "USD" },
      { amount_minor: "9007199254740993", currency: "USD" },
    ]);
    await capture(page, "currency-in-use-history-1366");
    await page.goto("/configuracion/habitaciones");
    await page.getByText("Editar habitación 103", { exact: true }).click();
    const roomForm = page.getByTestId("room-form-103");
    await roomForm.getByLabel("Activa", { exact: true }).uncheck();
    await roomForm.getByRole("button", { name: "Guardar", exact: true }).click();
    await expect(page.getByTestId("config-success")).toContainText("Habitación guardada");
    await expect(page.getByRole("row").filter({ hasText: "Estándar 103" })).toContainText(
      "Retirada",
    );
    await capture(page, "room-retired-1366");
    await db.query(
      "update public.assistant_settings set hotel_facts='[]'::jsonb,fixture_provider=false where property_id=$1",
      [propertyId],
    );
    await page.goto("/configuracion/asistente");
    await expect(
      page.getByText("Todavía no hay datos del hotel. El asistente responderá que no los conoce."),
    ).toBeVisible();
    await expect(page.getByText("Demostración determinista · sin inferencia pagada")).toHaveCount(
      0,
    );
    await capture(page, "facts-unknown-assistant-unavailable-1366");
    await db.query("revoke select on public.assistant_settings from authenticated");
    try {
      await page.reload();
      await expect(
        page.getByText("No se pudo leer la configuración del asistente. Su modo es desconocido."),
      ).toBeVisible();
      await expect(
        page.getByText("No se pudieron cargar los datos del hotel. Recargue la página."),
      ).toBeVisible();
      await capture(page, "facts-mode-read-failed-1366");
    } finally {
      await db.query("grant select on public.assistant_settings to authenticated");
    }
    await db.query("update public.properties set name=$2 where id=$1", [
      propertyId,
      "Posada Ficticia de María Fernanda Rodríguez Villalobos y Julián Antonio de la Cruz Hernández",
    ]);
    await page.setViewportSize({ width: 320, height: 800 });
    await page.goto("/configuracion");
    await fits(page);
    await capture(page, "long-property-name-320");
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  } finally {
    await db.query("update public.rooms set active=$2 where id=$1", [room.id, room.active]);
    await db.query(
      "update public.assistant_settings set hotel_facts=$2::jsonb,fixture_provider=$3 where property_id=$1",
      [propertyId, JSON.stringify(settings.hotel_facts), settings.fixture_provider],
    );
    await db.query("update public.properties set name=$2 where id=$1", [propertyId, property.name]);
    await db.end();
    await owner.client.auth.signOut();
  }
});
