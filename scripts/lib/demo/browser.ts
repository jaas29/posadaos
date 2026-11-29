import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium, expect, type Page } from "@playwright/test";
import { addDays, localToday } from "@/contracts/dates";
import { PASSWORD, USERS } from "../../../tests/integration/helpers";
import { ROOT, featuredGuest, guardDemo, otaGuest, otaReference } from "./local";

async function main() {
  const origin = guardDemo();
  const today = localToday("America/Costa_Rica");
  const screenshots = process.argv.includes("--screenshots");
  const dir = resolve(ROOT, "docs/screenshots/demo");
  if (screenshots) await mkdir(dir, { recursive: true });
  const browser = await chromium.launch();
  try {
    const viewport = { width: 1440, height: 900 };
    const options = {
      viewport,
      locale: "es-CR",
      timezoneId: "America/Costa_Rica",
      baseURL: origin,
    };
    const staff = await browser.newContext(options);
    const guest = await browser.newContext(options);
    for (const context of [staff, guest]) {
      await context.route("**/*", (route) =>
        new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
      );
    }
    const page = await staff.newPage();
    async function capture(name: string, current: Page = page) {
      if (!screenshots) return;
      await current.waitForLoadState("networkidle");
      await expect(current.getByText("Cargando…", { exact: true })).toBeHidden();
      await current.evaluate(() => document.fonts.ready);
      await current.screenshot({ path: resolve(dir, `${name}.png`), animations: "disabled" });
    }
    await page.goto("/ingresar");
    await page.getByLabel("Correo electrónico").fill(USERS.owner);
    await page.getByLabel("Contraseña").fill(PASSWORD);
    await page.getByRole("button", { name: "Ingresar", exact: true }).click();
    await expect(page).toHaveURL(/\/hoy/, { timeout: 15_000 });
    await page.goto("/hoy?vista=llegadas");
    const arrival = page.getByRole("link", { name: featuredGuest, exact: true });
    await expect(arrival).toBeVisible();
    await expect(page.getByTestId("count-salidas")).toContainText(/[1-9]/);
    await expect(page.getByTestId("count-en-casa")).toContainText(/[1-9]/);
    await expect(page.getByTestId("count-mensajes")).toContainText("3");
    const featuredPath = await arrival.getAttribute("href");
    if (!featuredPath) throw new Error("La llegada de Elena no tiene enlace.");
    await capture("01-hoy");
    if (screenshots) await arrival.scrollIntoViewIfNeeded();
    await capture("01-llegadas");

    await page.goto("/calendario?dias=7");
    await expect(page.getByRole("heading", { name: "Calendario", exact: true })).toBeVisible();
    await expect(page.getByText("Estándar 101", { exact: true }).first()).toBeVisible();
    await capture("02-calendario");
    await page.goto(featuredPath);
    await expect(page.getByTestId("guest-name")).toHaveText(featuredGuest);
    const featuredCode = /R-\d+/.exec(await page.getByTestId("reservation-code").innerText())?.[0];
    if (!featuredCode) throw new Error("La reserva de Elena no muestra su código.");
    await capture("03-reserva");
    await page.getByRole("link", { name: "Folios y saldo", exact: true }).click();
    const deposit = page.getByText("Anticipo por transferencia", { exact: true });
    await expect(deposit).toBeVisible();
    await expect(page.getByRole("heading", { name: "Folio USD", exact: true })).toBeVisible();
    if (screenshots) await deposit.scrollIntoViewIfNeeded();
    await capture("04-folio");

    await page.goto("/operaciones");
    await expect(
      page.getByText("Preparar 101 para la llegada de Elena", { exact: true }),
    ).toBeVisible();
    await expect(page.getByRole("heading", { name: "Fuera de servicio · 1" })).toBeVisible();
    await capture("05-operaciones");
    await page.getByRole("link", { name: "Mantenimiento", exact: true }).click();
    await expect(
      page.getByText("Revisar humedad y pintar Jardín 3", { exact: true }),
    ).toBeVisible();

    await page.goto("/importar");
    await page
      .getByTestId("batch-row")
      .filter({ hasText: "cloudbeds-volcan-clase.xlsx" })
      .getByRole("link", { name: "Ver detalle" })
      .click();
    await expect(page.getByTestId("batch-quarantined")).toHaveText("2");
    await capture("06-importacion");

    await page.goto("/canales");
    const channel = page.getByTestId("channel-card-aiosell");
    await expect(channel).toContainText("Última reserva recibida");
    await expect(channel.locator("dd").nth(1)).not.toHaveText("Nunca");
    await channel.getByRole("link", { name: "Ver mapeos y conflictos de Aiosell" }).click();
    await expect(page.getByText(/→ suite \/ suite-d-cp/).first()).toBeVisible();
    await capture("07-canales");
    await page.goto("/hoy?vista=llegadas");
    const ota = page.getByRole("link", { name: otaGuest, exact: true });
    await expect(ota).toHaveCount(1);
    await ota.click();
    await expect(page.getByTestId("reservation-status")).toHaveText("Confirmada");
    await expect(page.getByText(new RegExp(otaReference(today))).first()).toBeVisible();
    await capture("08-reserva-ota");

    await page.goto(
      `/reportes?desde=${addDays(today, -7)}&hasta=${addDays(today, 21)}&fecha=${today}`,
    );
    await expect(page.getByTestId("occupancy")).toContainText("%");
    await expect(page.getByTestId("revenue-table")).toBeVisible();
    await capture("09-reportes");
    if (screenshots) await page.getByTestId("revenue-table").scrollIntoViewIfNeeded();
    await capture("09-ingresos");

    await page.goto("/asistente");
    await expect(page.getByText("Demostración · texto simulado sin modelo de IA")).toBeVisible();
    await page.getByRole("textbox", { name: "Pregunta" }).fill("¿A qué hora es la entrada?");
    await page.getByRole("button", { name: "Preguntar", exact: true }).click();
    await expect(page.getByTestId("answer-text")).toContainText("15:00");
    await capture("10-asistente");
    await page
      .getByRole("textbox", { name: "Pregunta" })
      .fill(`Propón una tarea para la reserva ${featuredCode}`);
    await page.getByRole("button", { name: "Preguntar", exact: true }).click();
    const proposal = page.getByTestId("assistant-proposal");
    await expect(proposal.getByRole("link")).toHaveAttribute(
      "href",
      /\/operaciones\/tareas\/nueva\?/,
    );
    if (screenshots) await proposal.scrollIntoViewIfNeeded();
    await capture("10-propuesta");

    const publicPage = await guest.newPage();
    const params = new URLSearchParams({
      arrival: addDays(today, 62),
      departure: addDays(today, 64),
      rooms: "1",
      adults: "2",
      children: "0",
    });
    await publicPage.goto(`/reservar/demo-volcan?${params}`);
    await expect(publicPage.getByRole("heading", { name: "Reserve su estadía" })).toBeVisible();
    const option = publicPage.getByRole("link", { name: "Elegir habitación" }).first();
    await expect(option).toBeVisible();
    await capture("11-reserva-directa", publicPage);
    if (screenshots) await option.scrollIntoViewIfNeeded();
    await capture("11-habitaciones-disponibles", publicPage);
    console.log(
      "Playwright · Hoy, Calendario, folio, Operaciones, importación, reserva OTA, Reportes, asistente sin clave y reservas directas verificados.",
    );
  } finally {
    await browser.close();
  }
}

await main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
