import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import {
  bookingDate,
  bookingPlan,
  bookingPolicies,
  bookingSlug,
  bookingType,
  clearDirectBooking,
  prepareDirectBooking,
} from "../fixtures/direct-booking";
import { adminDb, PASSWORD, USERS } from "../integration/helpers";

const path = `/reservar/${bookingSlug}`;
const settings = "/configuracion/reservas-directas";

async function signIn(page: Page, email: string) {
  await page.goto("/ingresar");
  await page.getByLabel("Correo electrónico").fill(email);
  await page.getByLabel("Contraseña").fill(PASSWORD);
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page.getByTestId("staff-role")).toBeVisible();
}

async function axe(page: Page) {
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations).toEqual([]);
}

test("owner enables the page and guests complete ES and EN bookings; reception confirms a request", async ({
  browser,
  page,
  request,
}) => {
  test.setTimeout(90_000);
  const db = adminDb();
  try {
    await clearDirectBooking(db);
    await prepareDirectBooking(db);
    expect((await request.get(path)).status()).toBe(404);
    await signIn(page, USERS.owner);
    await page.goto(settings);
    await expect(page.getByText("Página cerrada", { exact: true })).toBeVisible();
    await expect(page.getByText("Cloudbeds y los canales externos")).toBeVisible();
    const bookingStatus = page.getByLabel("Estado de las reservas nuevas");
    const submitSettings = page.getByRole("button", { name: "Guardar reservas directas" });
    await expect(bookingStatus).toHaveValue("pending");
    await page.getByLabel("Habilitar reservas directas").check();
    await page.getByLabel(/Confirmo que PosadaOS/).check();
    await page.getByLabel("Plan de tarifas web (CRC)").selectOption(bookingPlan);
    await page.locator(`input[name="${bookingType}-sell"]`).check();
    for (const language of ["es", "en"] as const) {
      for (const [key, value] of Object.entries(bookingPolicies[language])) {
        await page.locator(`#${language}-${key}`).fill(value);
      }
    }
    await submitSettings.click();
    await expect(page.getByText("Página habilitada", { exact: true })).toBeVisible();
    await expect(page.getByLabel("Código HTML")).toHaveValue(
      /<a href="http.+\/reservar\/demo-volcan">Reservar<\/a>/,
    );
    await axe(page);

    const guestContext = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });
    const guestPage = await guestContext.newPage();
    async function bookGuest(english: boolean) {
      await guestPage.goto(path);
      if (english) await guestPage.getByRole("link", { name: "English", exact: true }).click();
      const lang = english ? "en" : "es";
      const main = guestPage.locator(`main[lang="${lang}"]`);
      await expect(main).toBeVisible();
      await main
        .getByLabel(english ? "Check-in" : "Llegada", { exact: true })
        .fill(bookingDate(english ? 13 : 10));
      await main
        .getByLabel(english ? "Check-out" : "Salida", { exact: true })
        .fill(bookingDate(english ? 14 : 12));
      await main
        .getByRole("button", { name: english ? "Check availability" : "Consultar disponibilidad" })
        .click();
      await expect(
        main.getByRole("heading", {
          name: english ? "Available rooms" : "Habitaciones disponibles",
        }),
      ).toBeVisible();
      const expectedTotal = new Intl.NumberFormat(english ? "en-CR" : "es-CR", {
        style: "currency",
        currency: "CRC",
      }).format(english ? 45000 : 90000);
      await expect(
        main
          .getByText(english ? "Stay total" : "Total de la estadía", { exact: true })
          .locator(".."),
      ).toContainText(expectedTotal);
      await axe(guestPage);
      expect(
        await guestPage.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
      ).toBe(true);
      await main.getByRole("link", { name: english ? /Choose room/ : /Elegir habitación/ }).click();
      await main
        .getByLabel(english ? "Full name" : "Nombre completo")
        .fill(english ? "English Test Guest" : "Huésped Web de Prueba");
      await main
        .getByLabel(english ? "Email address" : "Correo electrónico")
        .fill(english ? "guest-en@example.test" : "guest-es@example.test");
      await main
        .getByLabel("Teléfono / WhatsApp", { exact: true })
        .or(main.getByLabel("Phone / WhatsApp", { exact: true }))
        .fill("+506 0000-0010");
      await main.getByLabel(english ? "Country" : "País", { exact: true }).fill("Costa Rica");
      await expect(main.getByRole("checkbox", { name: /noticias|news/ })).not.toBeChecked();
      const consent = main.getByRole("checkbox", { name: /Acepto|I agree/ });
      await expect(consent).not.toBeChecked();
      await consent.check();
      if (english) await main.getByRole("checkbox", { name: /news/ }).check();
      await axe(guestPage);
      // The quote must be at least three seconds old before it can be submitted.
      await expect(async () => {
        await main
          .getByRole("button", {
            name: english ? "Confirm booking" : "Enviar solicitud de reserva",
            exact: true,
          })
          .click();
        await expect(guestPage).toHaveURL(/\/confirmacion\//, { timeout: 1500 });
      }).toPass({ timeout: 7_000, intervals: [1700] });
      await expect(
        main.getByRole("heading", { name: english ? "Booking confirmed" : "Solicitud recibida" }),
      ).toBeVisible();
      await expect(
        main.getByText(english ? "Pay on arrival." : "Pago al llegar.", { exact: true }),
      ).toBeVisible();
      await axe(guestPage);
      return (await main.getByText(/^R-\d{6}$/).innerText()).trim();
    }
    const code = await bookGuest(false);
    await page.goto(settings);
    await bookingStatus.selectOption("confirmed");
    await page.getByLabel(/Confirmo que PosadaOS/).check();
    await submitSettings.click();
    await expect(page.getByText("Configuración de reservas directas guardada.")).toBeVisible();
    await bookGuest(true);

    const staffPage = await browser.newPage();
    await signIn(staffPage, USERS.reception);
    await staffPage.goto("/hoy");
    await expect(staffPage.getByText("Reservas directas de la web")).toBeVisible();
    await staffPage.getByRole("link", { name: code, exact: true }).click();
    await expect(staffPage.getByRole("complementary", { name: "Precio y origen" })).toContainText(
      "Directa (web)",
    );
    await staffPage.getByRole("button", { name: "Confirmar reserva web" }).click();
    await expect(staffPage.getByText("Reserva web confirmada.")).toBeVisible();
    await staffPage.goto(`/reservas?q=${code}`);
    await expect(staffPage.getByRole("row").filter({ hasText: code })).toContainText(
      "Huésped Web de Prueba",
    );
    await staffPage.close();
    await guestContext.close();
  } finally {
    try {
      await clearDirectBooking(db);
    } finally {
      await db.end();
    }
  }
});
