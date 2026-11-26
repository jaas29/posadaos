// Read-only production not-found audit. Requires the already-leased local app; no setup/reset.
import { chromium, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
const port = Number(process.env.POSADA_APP_PORT);
if (port !== 3116 || process.env.POSADA_SLOT !== "16")
  throw Error("RD10 requires its exact assigned local slot16/app3116");
const browser = await chromium.launch();
const root = "docs/design/redesign-2026-11-13/proofs/RD10";
const results = [];
try {
  const context = await browser.newContext({ reducedMotion: "reduce" });
  const page = await context.newPage();
  await page.goto(`http://127.0.0.1:${port}/rd10-ruta-inexistente`);
  await expect(page).toHaveURL(/\/ingresar$/);
  await page.getByLabel("Correo electrónico").fill("propietaria@demo-volcan.test");
  await page.getByLabel("Contraseña").fill("Demo-Posada-2026");
  await page.getByRole("button", { name: "Ingresar", exact: true }).click();
  await expect(page).toHaveURL(/\/hoy/);
  for (const width of [1366, 320]) {
    await page.setViewportSize({ width, height: 768 });
    const response = await page.goto(`http://127.0.0.1:${port}/rd10-ruta-inexistente`);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Página no encontrada");
    await page.evaluate(() => document.fonts.ready);
    expect(response.status()).toBe(404);
    const axe = await new AxeBuilder({ page }).analyze();
    expect(axe.violations).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
      true,
    );
    await page.screenshot({ path: `${root}/not-found-${width}.png`, fullPage: true });
    results.push({
      route: "/rd10-ruta-inexistente",
      source: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
      status: response.status(),
      heading: await page.getByRole("heading", { level: 1 }).innerText(),
      viewport: page.viewportSize(),
      mode: "local slot16, fictional installation; read-only",
      axeViolations: axe.violations,
    });
  }
  writeFileSync(`${root}/not-found-outcomes.json`, JSON.stringify(results, null, 2) + "\n");
} finally {
  await browser.close();
}
