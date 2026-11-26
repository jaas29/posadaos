// pnpm docs:screenshots — README captures from THIS slot's fictional demo.
// With local Supabase running, start the app on the same slot with:
// POSADA_DEMO_MODE=1 POSADA_AI_PROVIDER=auto ANTHROPIC_API_KEY= pnpm dev
// Run pnpm docs:screenshots in another terminal. This resets the slot's disposable data
// with demo:day and captures six PNGs. Both assistant actions require the fixture provider.
import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { chromium, expect, type Page } from "@playwright/test";
import { PASSWORD, USERS } from "../tests/integration/helpers";

const ROOT = resolve(import.meta.dirname, "..");
const OUT = resolve(ROOT, "docs", "screenshots");
const port = Number(process.env.POSADA_APP_PORT ?? 3100 + Number(process.env.POSADA_SLOT ?? 0));
const BASE = `http://127.0.0.1:${port}`;

async function shot(page: Page, name: string, height = 1200) {
  await expect(page.getByText("Cargando…", { exact: true })).toBeHidden();
  await expect(page.getByTestId("property-name")).toHaveText("Hotel Demo Volcán");
  await expect(page.getByRole("main").getByRole("alert")).toHaveCount(0);
  await page.setViewportSize({ width: 1440, height });
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
  await page.screenshot({
    path: resolve(OUT, `${name}.png`),
    animations: "disabled",
    caret: "hide",
    style: "nextjs-portal { visibility: hidden; }",
  });
  console.log(`  docs/screenshots/${name}.png`);
}

async function main() {
  const seeded = spawnSync("pnpm", ["-s", "demo:day"], { cwd: ROOT, stdio: "inherit" });
  if (seeded.status !== 0) throw new Error("demo:day falló");
  mkdirSync(OUT, { recursive: true });

  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1440, height: 1200 },
      reducedMotion: "reduce",
    });
    await page.goto(`${BASE}/ingresar`);
    await page.getByLabel("Correo electrónico").fill(USERS.owner);
    await page.getByLabel("Contraseña").fill(PASSWORD);
    await page.getByRole("button", { name: "Ingresar" }).click();
    await expect(page).toHaveURL(`${BASE}/hoy`);
    await expect(page.getByRole("heading", { name: /^Hoy,/ })).toBeVisible();

    const reservation = await page
      .getByRole("link", { name: "Entrada: Familia Ejemplo Rojas" })
      .getAttribute("href");
    if (!reservation?.endsWith("/estadia")) throw new Error("No se encontró la reserva ficticia.");
    await shot(page, "01-hoy", 1440);

    await page.goto(`${BASE}/operaciones?tipo=cleaning`);
    await expect(page.getByRole("heading", { name: "Registro de habitaciones" })).toBeVisible();
    await shot(page, "02-limpieza");

    await page.goto(`${BASE}/calendario`);
    await expect(page.getByTestId("calendar-entry").first()).toBeVisible();
    await shot(page, "03-calendario", 1440);

    await page.goto(`${BASE}${reservation.slice(0, -"/estadia".length)}`);
    await expect(page.getByTestId("guest-name")).toBeVisible();
    await expect(page.getByTestId("guest-name")).toContainText("Familia Ejemplo Rojas");
    await shot(page, "04-reserva");

    await page.goto(`${BASE}/mensajes?canal=whatsapp`);
    await page
      .getByRole("region", { name: "Lista de conversaciones" })
      .getByRole("link", { name: "Sin huésped vinculado" })
      .click();
    await expect(page.getByTestId("suggest-reply")).toContainText(
      "Modo demostración (sin modelo de IA).",
    );
    await page.getByRole("button", { name: "Sugerir respuesta" }).click();
    await expect(page.getByTestId("suggestion-result")).toHaveAttribute("data-blocked", "0");
    await expect(page.getByTestId("assistant-meta")).toContainText(
      "Demostración: texto simulado sin modelo de IA",
    );
    await expect(page.getByLabel("Borrador")).toHaveValue(/Hotel Demo Volcán/);
    await shot(page, "05-asistente", 1440);

    await page.goto(`${BASE}/asistente`);
    await expect(page.getByText("Demostración · texto simulado sin modelo de IA")).toBeVisible();
    await page.getByLabel("Pregunta").fill("¿Qué llegadas hay hoy?");
    await page.getByRole("button", { name: "Preguntar" }).click();
    await expect(page.getByTestId("answer-text")).toContainText("Familia Ejemplo Rojas");
    await shot(page, "06-preguntas", 1580);
  } finally {
    await browser.close();
  }
}

main().then(
  () => process.exit(0),
  (error: unknown) => {
    console.error(error);
    process.exit(1);
  },
);
