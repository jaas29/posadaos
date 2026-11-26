// Bosque's small assistant entry is navigation, and suggestions remain editable before inference.
import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { mkdirSync } from "node:fs";

const evidence = "docs/design/redesign-2026-11-15/implementation";
test("Bosque assistant welcome, narrow menu/account focus and deliberate prompt submission", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/ingresar");
  await page.getByLabel("Correo electrónico").fill("recepcion@demo-volcan.test");
  await page.getByLabel("Contraseña").fill("Demo-Posada-2026");
  await page.getByRole("button", { name: "Ingresar", exact: true }).click();
  await expect(page).toHaveURL(/\/hoy$/);
  await page.getByRole("link", { name: "Tu asistente", exact: true }).click();
  await expect(page).toHaveURL(/\/asistente$/);
  await expect(page.getByRole("heading", { level: 1 })).toContainText("¿En qué le ayudo hoy?");
  await expect(page.getByTestId("answer-result")).toHaveCount(0);
  mkdirSync(evidence, { recursive: true });
  for (const width of [1440, 1366, 1280, 1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 768 });
    await page.evaluate(async () => {
      await document.fonts.ready;
      window.scrollTo(0, 0);
    });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await page.screenshot({ path: `${evidence}/assistant-welcome-${width}.png`, fullPage: true });
  }
  const account = page.locator(".staff-mobile-menu > summary");
  await account.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Salir", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(account).toBeFocused();
  const menu = page.getByRole("navigation", { name: "Principal", exact: true }).locator("summary");
  await menu.focus();
  await page.keyboard.press("Enter");
  await expect(
    page
      .getByRole("navigation", { name: "Principal", exact: true })
      .getByRole("link", { name: "Calendario", exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toBeFocused();
  await page
    .getByRole("button", { name: "Conoce tu hotel ¿A qué hora es la entrada?", exact: true })
    .click();
  await expect(page.getByLabel("Pregunta", { exact: true })).toBeFocused();
  await expect(page.getByLabel("Pregunta", { exact: true })).toHaveValue(
    "¿A qué hora es la entrada?",
  );
  await expect(page.getByTestId("answer-result")).toHaveCount(0);
  await page.getByRole("button", { name: "Preguntar", exact: true }).click();
  await expect(page.getByTestId("answer-result")).toBeVisible();
  await expect(page.getByTestId("assistant-references")).toContainText("Hora de entrada");
});
