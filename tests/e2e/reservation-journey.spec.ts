import { expect, test, type Page } from "@playwright/test";
import { addDays, localToday } from "../../src/contracts/dates";

const PASSWORD = "Demo-Posada-2026";
const arrival = addDays(localToday("America/Costa_Rica"), 30);
const departure = addDays(arrival, 2);

/** App alerts only; Next.js also renders a role="alert" route announcer. */
const appAlert = (page: Page) => page.locator('[role="alert"]:not(#__next-route-announcer__)');

async function signIn(page: Page, email: string, password = PASSWORD) {
  await page.goto("/ingresar");
  await page.getByLabel("Correo electrónico").fill(email);
  await page.getByLabel("Contraseña").fill(password);
  await page.getByRole("button", { name: "Ingresar" }).click();
}

async function fillSuiteReservation(page: Page, guest: string) {
  await page.getByRole("link", { name: "Nueva reserva" }).first().click();
  await expect(page.getByRole("heading", { name: "Nueva reserva" })).toBeVisible();
  await page.getByLabel("Llegada").fill(arrival);
  await page.getByLabel("Salida").fill(departure);
  await page.getByLabel("Adultos").fill("2");
  await page
    .getByLabel("Tipo de habitación")
    .selectOption({ label: "Suite Vista al Volcán (máx. 2)" });
  await page.getByLabel("Nombre completo").fill(guest);
  await page.getByRole("button", { name: "Crear reserva" }).click();
}

test("anonymous visitors are sent to the Spanish login and bad credentials are explained", async ({
  page,
}) => {
  await page.goto("/calendario");
  await expect(page).toHaveURL(/\/ingresar$/);
  await signIn(page, "recepcion@demo-volcan.test", "contraseña-incorrecta");
  await expect(appAlert(page)).toHaveText("Correo o contraseña incorrectos.");
});

test("reception creates a reservation, sees it on the calendar, and a conflicting booking is denied", async ({
  page,
}) => {
  await signIn(page, "recepcion@demo-volcan.test");
  await expect(page).toHaveURL(/\/hoy/);
  await expect(page.getByTestId("staff-role")).toHaveText("Recepción");
  await expect(page.getByTestId("property-name")).toHaveText("Hotel Demo Volcán");
  await expect(page.getByText("Datos ficticios")).toBeVisible();

  await fillSuiteReservation(page, "Huésped E2E Ficticio");
  await expect(page.getByText(/Reserva R-\d{6} creada\./)).toBeVisible();
  const code = (await page.getByTestId("reservation-code").textContent())!.replace("Reserva ", "");
  await expect(page.getByTestId("guest-name")).toHaveText("Huésped E2E Ficticio");

  await page.getByRole("link", { name: "Ver en el calendario" }).click();
  const entry = page.locator(`[data-testid="calendar-entry"][data-code="${code}"]`);
  await expect(entry).toBeVisible();
  await expect(entry).toContainText("Huésped E2E Ficticio");
  await expect(page.getByTestId("unassigned-SUI")).toContainText(code);
  await expect(page.getByTestId(`availability-SUI-${arrival}`)).toHaveText("0");
  await expect(page.getByTestId(`availability-SUI-${departure}`)).toHaveText("1");

  await fillSuiteReservation(page, "Huésped en Conflicto");
  await expect(appAlert(page)).toContainText("Sin disponibilidad");
  await expect(appAlert(page)).toContainText("No hay disponibilidad");
  // The user's input is preserved after the rejection.
  await expect(page.getByLabel("Nombre completo")).toHaveValue("Huésped en Conflicto");
  await expect(page.getByLabel("Llegada")).toHaveValue(arrival);

  await page.getByRole("button", { name: "Salir" }).click();
  await expect(page).toHaveURL(/\/ingresar$/);
  await page.goto("/calendario");
  await expect(page).toHaveURL(/\/ingresar$/);
});

test("the owner signs in with the owner role and sees the same booking", async ({ page }) => {
  await signIn(page, "propietaria@demo-volcan.test");
  await expect(page.getByTestId("staff-role")).toHaveText("Propietario/a");
  await page.goto(`/calendario?desde=${arrival}`);
  await expect(page.getByTestId("unassigned-SUI")).toContainText("Huésped E2E Ficticio");
});

test("staff of another property cannot see this property's bookings", async ({ page }) => {
  await signIn(page, "recepcion@demo-lago.test");
  await expect(page.getByTestId("property-name")).toHaveText("Posada Demo del Lago");
  await page.goto(`/calendario?desde=${arrival}`);
  await expect(page.getByText("Huésped E2E Ficticio")).toHaveCount(0);
  await expect(page.getByText("No hay reservas en este rango de fechas.")).toBeVisible();
});
