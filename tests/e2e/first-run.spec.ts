import { expect, test } from "@playwright/test";
import { adminDb } from "../integration/helpers";

test.use({ trace: "off", screenshot: "off", video: "off" });

test("an installer creates the first property, signs in and opens room settings", async ({
  page,
}) => {
  test.skip(process.env.POSADA_TEST_FIRST_RUN !== "1", "Requiere el slot 12 sin datos de demo.");
  const dbUrl = new URL(process.env.POSADA_LOCAL_DB_URL ?? "");
  if (process.env.POSADA_SLOT !== "12" || dbUrl.port !== "55242") {
    throw new Error("La prueba de configuración inicial requiere la base local del slot 12.");
  }

  const db = adminDb();
  try {
    const { rows } = await db.query(
      "select public.first_run_available() available, exists (select 1 from auth.users) has_users",
    );
    expect(rows[0]).toEqual({ available: true, has_users: false });
  } finally {
    await db.end();
  }

  const email = "propietaria-inicial@demo-volcan.test";
  const password = "Clave-Ficticia-2026";
  const token = process.env.POSADA_SETUP_TOKEN;
  if (!token) throw new Error("Defina un POSADA_SETUP_TOKEN ficticio para la prueba.");

  await page.goto("/bienvenida");
  await expect(page.getByRole("heading", { name: "Configuración inicial" })).toBeVisible();
  await page.getByLabel("Nombre del propietario").fill("Propietaria de prueba");
  await page.getByLabel("Correo electrónico").fill(email);
  await page.getByLabel("Contraseña").fill(password);
  await page.getByLabel("Token de configuración").fill(token);
  await page.getByLabel("Nombre de la propiedad").fill("Hotel Demo Volcán");
  await page.getByLabel("Identificador (slug)").fill("hotel-demo-volcan");
  await expect(page.getByLabel("Zona horaria")).toHaveValue("America/Costa_Rica");
  await page.getByLabel("Moneda predeterminada").fill("CRC");
  await page.getByRole("button", { name: "Crear propiedad e ir a ingresar" }).click();
  await expect(page).toHaveURL(/\/ingresar$/);

  await page.goto("/bienvenida");
  await expect(page).toHaveURL(/\/ingresar$/);
  await page.getByLabel("Correo electrónico").fill(email);
  await page.getByLabel("Contraseña").fill(password);
  await page.getByRole("button", { name: "Ingresar", exact: true }).click();
  await expect(page).toHaveURL(/\/hoy$/);
  await expect(page.getByTestId("property-name")).toHaveText("Hotel Demo Volcán");

  await page.goto("/configuracion/habitaciones");
  await expect(
    page.getByRole("heading", { name: "Habitaciones · Hotel Demo Volcán", exact: true }),
  ).toBeVisible();
  await page.goto("/bienvenida");
  await expect(page).toHaveURL(/\/ingresar$/);
});
