import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";

async function login(page: Page, email = "propietaria@demo-volcan.test") {
  await page.goto("/ingresar");
  await page.getByLabel("Correo electrónico").fill(email);
  await page.getByLabel("Contraseña").fill("Demo-Posada-2026");
  await page.getByRole("button", { name: "Ingresar", exact: true }).click();
  await expect(page).toHaveURL(/\/hoy$/);
}

async function accessible(page: Page) {
  const result = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
    .analyze();
  expect(result.violations).toEqual([]);
}

test("entry redirects, invalid login retains email and focuses its real error", async ({
  page,
}) => {
  await page.goto("/");
  await expect(page).toHaveURL(/\/ingresar$/);
  await page.getByLabel("Correo electrónico").fill("correo-inválido");
  await page.getByRole("button", { name: "Ingresar", exact: true }).focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("#sign-in-error").getByRole("alert")).toContainText(
    "Ingrese un correo electrónico válido.",
  );
  await expect(page.getByLabel("Correo electrónico")).toHaveValue("correo-inválido");
  await expect(page.locator("#sign-in-error")).toBeFocused();
  await accessible(page);
  await page.getByLabel("Correo electrónico").fill("propietaria@demo-volcan.test");
  await page.getByLabel("Contraseña").fill("Demo-Posada-2026");
  await page.getByLabel("Contraseña").press("Enter");
  await expect(page).toHaveURL(/\/hoy$/);
  await page.goto("/");
  await expect(page).toHaveURL(/\/hoy$/);
});

test("grouped sidebar preserves owner routes, keyboard dismissal and skip link", async ({
  page,
}) => {
  await login(page);
  const nav = page.getByRole("navigation", { name: "Principal", exact: true });
  for (const label of ["Hoy", "Calendario", "Huéspedes", "Limpieza", "Mensajes"])
    await expect(nav.getByRole("link", { name: label, exact: true })).toBeVisible();
  for (const path of [
    "/reservas",
    "/folios",
    "/experiencias",
    "/reportes",
    "/tarifas",
    "/asistente",
    "/importar",
    "/configuracion",
    "/canales",
  ])
    await expect(nav.locator(`a[href="${path}"]:visible`)).toBeVisible();
  await nav.getByRole("link", { name: "Configuración", exact: true }).press("Enter");
  await expect(page).toHaveURL(/\/configuracion$/);
  await expect(nav.locator("details")).toHaveAttribute("open", "");
  await page.getByRole("link", { name: "Saltar al contenido" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.locator("main")).toBeFocused();
  await expect(page.getByLabel("Fuente de datos")).toContainText("Inventario de PosadaOS");
  await accessible(page);
});

test("narrow navigation reflows, keeps permission filtering and reduced motion", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 390, height: 844 });
  await login(page, "recepcion@demo-volcan.test");
  const nav = page.getByRole("navigation", { name: "Principal", exact: true });
  const menu = nav.locator("summary");
  await menu.focus();
  await page.keyboard.press("Enter");
  await expect(nav.getByRole("link", { name: "Calendario", exact: true })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Configuración", exact: true })).toHaveCount(0);
  await expect(nav.getByRole("link", { name: "Canales", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(menu).toBeFocused();
  await page.goto("/ingresar");
  await accessible(page);
  const overflowing = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
  expect(overflowing).toBe(false);
  const transition = await page
    .getByRole("button", { name: "Ingresar", exact: true })
    .evaluate((element) => parseFloat(getComputedStyle(element).transitionDuration));
  expect(transition).toBeLessThanOrEqual(0.001);
  await page.setViewportSize({ width: 320, height: 768 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
});
