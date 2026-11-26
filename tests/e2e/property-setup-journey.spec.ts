// A20/A17 journey: the owner configures a NEW fictional property end to end in Spanish,
// provisions a reception login, that person sees only the new property, then is revoked
// and loses access in the session that is still open.
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { assertLocal } from "../integration/helpers";

// Temporary credentials must never enter Playwright traces or screenshots.
test.use({ trace: "off", screenshot: "off", video: "off" });

const PASSWORD = "Demo-Posada-2026";
const RUN = Date.now().toString(36);
const SLUG = `posada-e2e-${RUN}`;
const PROPERTY = `Posada Ficticia E2E ${RUN}`;
const STAFF_EMAIL = `recepcion-${SLUG}@ejemplo.test`;
const STAFF_PASSWORD = "Clave-Ficticia-E2E-2026";

async function cleanup() {
  const url = process.env.POSADA_LOCAL_DB_URL!;
  assertLocal(url);
  const db = new pg.Client({ connectionString: url });
  await db.connect();
  try {
    const { rows } = await db.query<{ id: string }>(
      "select id from public.properties where slug like 'posada-e2e-%'",
    );
    for (const { id } of rows) {
      for (const table of [
        "audit_events",
        "rooms",
        "room_types",
        "finance_currencies",
        "channel_accounts",
        "assistant_settings",
        "memberships",
      ]) {
        await db.query(`delete from public.${table} where property_id = $1`, [id]);
      }
      await db.query("delete from public.properties where id = $1", [id]);
    }
    await db.query("delete from auth.users where email like 'recepcion-posada-e2e-%'");
  } finally {
    await db.end();
  }
}

test.beforeAll(cleanup);
test.afterAll(cleanup);

async function signIn(page: Page, email: string, password = PASSWORD) {
  await page.goto("/ingresar");
  await page.getByLabel("Correo electrónico").fill(email);
  await page.getByLabel("Contraseña").fill(password);
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page).toHaveURL(/\/hoy/);
}

const success = (page: Page) => page.getByTestId("config-success");
async function proof(page: Page, name: string) {
  await page.evaluate(async () => {
    await document.fonts.ready;
  });
  await page.screenshot({
    path: `docs/design/redesign-2026-11-15/implementation/RD09/${name}.png`,
    fullPage: true,
  });
}

test("owner configures a new property, provisions reception, then revokes it", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const ownerContext = await browser.newContext();
  const owner = await ownerContext.newPage();
  await owner.setViewportSize({ width: 1366, height: 768 });
  await signIn(owner, "propietaria@demo-volcan.test");
  await expect(owner.getByTestId("property-name")).toHaveText("Hotel Demo Volcán");

  // 1. Create the property (validation error first, in Spanish, on the right field).
  await owner.getByRole("link", { name: "Configuración", exact: true }).click();
  await owner.getByRole("link", { name: "Nueva propiedad" }).click();
  const form = owner.getByTestId("new-property-form");
  await form.getByLabel("Nombre de la propiedad").fill(PROPERTY);
  await form.getByLabel("Identificador").fill("Con Espacios");
  await form.getByLabel("Su nombre visible en esta propiedad").fill("Ana (E2E)");
  await form.getByLabel("Moneda principal (ISO)").fill("USD");
  await form.getByRole("button", { name: "Crear propiedad" }).click();
  await expect(owner.getByTestId("config-outcome")).toContainText("identificador");
  await expect(form.getByLabel("Identificador")).toHaveAttribute("aria-invalid", "true");
  await expect(form.getByLabel("Nombre de la propiedad")).toHaveValue(PROPERTY);
  await form.getByLabel("Identificador").fill(SLUG);
  await form.getByLabel("Zona horaria").selectOption("America/Panama");
  await form.getByLabel("Propiedad de demostración (datos ficticios)").check();
  await form.getByRole("button", { name: "Crear propiedad" }).click();
  await expect(success(owner)).toContainText("Propiedad creada");
  await expect(owner.getByTestId("property-name")).toHaveText(PROPERTY);
  await expect(owner.getByLabel("Propiedad activa")).toBeVisible();
  await proof(owner, "new-property-saved");

  // 2. Profile and currencies.
  const currencyForm = owner.getByTestId("currency-form");
  await currencyForm.getByLabel("Código de moneda (ISO)").fill("CRC");
  await currencyForm.getByRole("button", { name: "Habilitar moneda" }).click();
  await expect(success(owner)).toContainText("Moneda guardada");
  await expect(owner.getByTestId("currencies")).toContainText("CRC");
  await owner.getByText("Editar perfil", { exact: true }).click();
  const profile = owner.getByTestId("profile-form");
  await profile.getByLabel("Hora de entrada").fill("14:00");
  await profile.getByRole("button", { name: "Guardar perfil" }).click();
  await expect(success(owner)).toContainText("Perfil guardado");

  // 3. Room type and rooms.
  await owner.getByRole("link", { name: "Habitaciones" }).first().click();
  await proof(owner, "rooms-empty-new-property-1366");
  const newType = owner.getByTestId("room-type-new");
  await newType.getByLabel("Código").fill("DBL");
  await newType.getByLabel("Nombre del tipo").fill("Doble ficticia");
  await newType.getByLabel("Ocupación máxima").fill("3");
  await newType.getByRole("button", { name: "Agregar tipo" }).click();
  await expect(success(owner)).toContainText("Tipo de habitación guardado");
  for (const code of ["E1", "E2"]) {
    const room = owner.getByTestId("room-new-DBL");
    await room.getByLabel("Número").fill(code);
    await room.getByLabel("Nombre").fill(`Habitación ${code}`);
    await room.getByRole("button", { name: "Agregar habitación" }).click();
    await expect(success(owner)).toContainText("Habitación guardada");
  }
  await expect(owner.getByTestId("rooms-DBL").locator("li")).toHaveCount(2);

  // 4. Assistant hotel facts.
  await owner.getByRole("link", { name: "Datos del hotel" }).click();
  await proof(owner, "facts-empty-new-property-1366");
  const fact = owner.getByTestId("fact-new");
  await fact.getByLabel("Tema").selectOption("parking");
  await fact.getByLabel("Título").fill("Parqueo");
  await fact
    .getByLabel("Texto en español")
    .fill("Parqueo ficticio gratuito dentro de la propiedad.");
  await fact.getByRole("button", { name: "Agregar dato" }).click();
  await expect(success(owner)).toContainText("Dato del hotel guardado");
  await expect(owner.getByTestId("facts")).toContainText("Parqueo");
  await proof(owner, "fact-saved");

  // 5. Channel account (non-secret identity only).
  await owner.getByRole("link", { name: "Cuentas de canal" }).click();
  await expect(owner.getByRole("link", { name: "Canales" }).last()).toHaveAttribute(
    "href",
    "/canales",
  );
  await proof(owner, "channels-empty-new-property-1366");
  const account = owner.getByTestId("channel-new");
  await account.getByLabel("Proveedor").fill("email");
  await account.getByLabel("Referencia de cuenta").fill(`${SLUG}-correo`);
  await account.getByRole("button", { name: "Agregar cuenta" }).click();
  await expect(owner.getByTestId("config-outcome")).toContainText("dirección del remitente");
  await account.getByLabel("Correo remitente").fill("reservas@posada-e2e.test");
  await account.getByRole("button", { name: "Agregar cuenta" }).click();
  await expect(success(owner)).toContainText("Cuenta de canal guardada");

  // 6. Provision a reception login.
  await owner.getByRole("link", { name: "Personal" }).click();
  const provision = owner.getByTestId("provision-form");
  await provision.getByLabel("Correo electrónico").fill(STAFF_EMAIL);
  await provision.getByLabel("Nombre visible").fill("Recepción E2E");
  await provision.getByLabel("Rol").selectOption("reception");
  await provision.getByLabel("Contraseña inicial (solo usuarios nuevos)").fill(STAFF_PASSWORD);
  await provision.getByRole("button", { name: "Dar acceso" }).click();
  await expect(success(owner)).toContainText("Usuario creado");
  await expect(owner.getByTestId(`staff-row-${STAFF_EMAIL}`)).toContainText("Activo");

  // 7. The new reception member signs in and sees only the new property.
  const staffContext = await browser.newContext();
  const staff = await staffContext.newPage();
  await signIn(staff, STAFF_EMAIL, STAFF_PASSWORD);
  await expect(staff.getByTestId("property-name")).toHaveText(PROPERTY);
  await expect(staff.getByTestId("staff-role")).toHaveText("Recepción");
  await expect(staff.getByLabel("Propiedad activa")).toHaveCount(0);
  await expect(staff.getByRole("link", { name: "Configuración" })).toHaveCount(0);
  await staff.goto("/calendario");
  await expect(staff.getByText("Doble ficticia")).toBeVisible();
  await expect(staff.getByText("Habitación Estándar")).toHaveCount(0);
  await staff.goto("/configuracion");
  await expect(staff).toHaveURL(/\/hoy/);
  await proof(staff, "reception-config-denied");

  // 8. Owner revokes; the open session loses access on its next request.
  await owner
    .getByTestId(`staff-row-${STAFF_EMAIL}`)
    .getByRole("button", { name: "Revocar acceso" })
    .click();
  await expect(owner.getByTestId(`staff-row-${STAFF_EMAIL}`)).toContainText("¿Revocar el acceso");
  await expect(owner.getByLabel("Contraseña inicial (solo usuarios nuevos)")).toHaveValue("");
  await proof(owner, "staff-revoke-confirmation");
  await owner
    .getByTestId(`staff-row-${STAFF_EMAIL}`)
    .getByRole("button", { name: "Confirmar revocación" })
    .click();
  await expect(success(owner)).toContainText("Acceso revocado");
  await expect(owner.getByTestId(`staff-row-${STAFF_EMAIL}`)).toContainText("Revocado");
  await proof(owner, "staff-revoked");
  await staff.goto("/reservas");
  await expect(staff.getByText("Acceso no disponible")).toBeVisible();
  await proof(staff, "revoked-session-denied");
  await expect(staff.getByText("Doble ficticia")).toHaveCount(0);

  // 9. Owner switches back to the demo property.
  await owner.getByLabel("Propiedad activa").selectOption({ label: "Hotel Demo Volcán" });
  await owner.getByRole("button", { name: "Cambiar" }).click();
  await expect(owner.getByTestId("property-name")).toHaveText("Hotel Demo Volcán");

  await staffContext.close();
  await ownerContext.close();
});
