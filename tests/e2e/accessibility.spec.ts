// A20 accessibility pass: automated WCAG 2.1 A/AA checks (axe-core) on the main Spanish
// desktop routes, plus keyboard reachability, visible focus, lang="es" and form labels.
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";

const PASSWORD = "Demo-Posada-2026";

async function signIn(page: Page, email: string) {
  await page.goto("/ingresar");
  await page.getByLabel("Correo electrónico").fill(email);
  await page.getByLabel("Contraseña").fill(PASSWORD);
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page).toHaveURL(/\/hoy/);
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
  await expect(page.getByText("Cargando…", { exact: true })).toHaveCount(0);
}

const OWNER_ROUTES = [
  "/hoy",
  "/hoy?vista=limpieza",
  "/calendario",
  "/reservas",
  "/reservas/nueva",
  "/huespedes",
  "/huespedes/nuevo",
  "/tarifas",
  "/folios",
  "/operaciones",
  "/operaciones/tareas/nueva",
  "/operaciones/bloqueos",
  "/experiencias",
  "/experiencias/catalogo",
  "/experiencias/nueva",
  "/mensajes",
  "/mensajes/nueva",
  "/reportes",
  "/importar",
  "/asistente",
  "/canales",
  "/canales/booking",
  "/canales/expedia",
  "/configuracion",
  "/configuracion/habitaciones",
  "/configuracion/asistente",
  "/configuracion/canales",
  "/configuracion/personal",
  "/configuracion/nueva-propiedad",
];

// Contrast is measured on the finished screen, not halfway through an entrance animation.
test.use({ contextOptions: { reducedMotion: "reduce" } });

async function axe(page: Page) {
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
  await expect(page.getByText("Cargando…", { exact: true })).toHaveCount(0);
  const results = await new AxeBuilder({ page }).analyze();
  return results.violations.map((v) => ({
    id: v.id,
    impact: v.impact,
    help: v.help,
    targets: v.nodes.slice(0, 5).map((n) => n.target.join(" ")),
  }));
}

test("login page: lang=es, labelled controls, understandable error, no axe violations", async ({
  page,
}) => {
  await page.goto("/ingresar");
  await expect(page.locator("html")).toHaveAttribute("lang", "es");
  expect(await axe(page)).toEqual([]);
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page.getByText("Ingrese un correo electrónico válido.")).toBeVisible();
  expect(await axe(page)).toEqual([]);
});

test("owner routes have no WCAG 2.1 A/AA violations detected by axe", async ({ page }) => {
  test.setTimeout(240_000);
  await signIn(page, "propietaria@demo-volcan.test");
  const report: Record<string, unknown> = {};
  for (const route of OWNER_ROUTES) {
    await page.goto(route);
    await expect(page.locator("main").first()).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("lang", "es");
    const violations = await axe(page);
    if (violations.length) report[route] = violations;
  }
  expect(report).toEqual({});
});

test("reception routes have no axe violations and no configuration link", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page, "recepcion@demo-volcan.test");
  await expect(page.getByRole("link", { name: "Configuración" })).toHaveCount(0);
  const report: Record<string, unknown> = {};
  for (const route of [
    "/hoy",
    "/calendario",
    "/reservas/nueva",
    "/operaciones",
    "/mensajes",
    "/folios",
  ]) {
    await page.goto(route);
    const violations = await axe(page);
    if (violations.length) report[route] = violations;
  }
  expect(report).toEqual({});
});

test("keyboard: Tab reaches the main navigation with a visible focus indicator", async ({
  page,
}) => {
  await signIn(page, "propietaria@demo-volcan.test");
  const reached: string[] = [];
  for (let i = 0; i < 40; i += 1) {
    await page.keyboard.press("Tab");
    const info = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      if (!el || el === document.body) return null;
      const style = getComputedStyle(el);
      return {
        text: el.innerText.trim(),
        outline: style.outlineStyle !== "none" && parseFloat(style.outlineWidth) > 0,
        shadow: style.boxShadow !== "none",
      };
    });
    if (!info) continue;
    expect(info.outline || info.shadow, `foco visible en "${info.text}"`).toBe(true);
    reached.push(info.text);
    if (info.text === "Más") {
      await page.keyboard.press("Enter");
    }
    if (info.text === "Configuración") break;
  }
  expect(reached).toEqual(expect.arrayContaining(["Calendario", "Reservas", "Configuración"]));

  // Enter on a focused link navigates; forms are operable from the keyboard.
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/configuracion$/);
  await page.getByLabel("Código de moneda (ISO)").focus();
  await page.keyboard.type("1");
  await page.keyboard.press("Enter");
  const alert = page.getByTestId("config-outcome");
  await expect(alert).toContainText("código ISO de 3 letras");
  await expect(page.getByLabel("Código de moneda (ISO)")).toHaveAttribute("aria-invalid", "true");
});

test("every visible form control on the main forms has an accessible name", async ({ page }) => {
  await signIn(page, "propietaria@demo-volcan.test");
  for (const route of [
    "/reservas/nueva",
    "/huespedes/nuevo",
    "/operaciones/tareas/nueva",
    "/mensajes/nueva",
    "/configuracion/personal",
    "/configuracion/nueva-propiedad",
  ]) {
    await page.goto(route);
    const unnamed = await page.evaluate(() =>
      [...document.querySelectorAll("input, select, textarea")]
        .filter((el) => (el as HTMLInputElement).type !== "hidden")
        .filter((el) => {
          const e = el as HTMLInputElement;
          const labelled =
            (e.labels && e.labels.length > 0) ||
            e.getAttribute("aria-label") ||
            e.getAttribute("aria-labelledby") ||
            e.getAttribute("title");
          return !labelled;
        })
        .map((el) => el.outerHTML.slice(0, 120)),
    );
    expect(unnamed, route).toEqual([]);
  }
});
