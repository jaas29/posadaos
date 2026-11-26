// Hoy: reception lands here after signing in, sees today's arrivals and reaches check-in
// from the row. Fictional data only.
import { expect, test } from "@playwright/test";
import { addDays, localToday } from "../../src/contracts/dates";
import { newKey, signedIn, stay, TYPES, USERS } from "../integration/helpers";

const PASSWORD = "Demo-Posada-2026";

test("reception lands on Hoy, finds an arrival and reaches its check-in", async ({ page }) => {
  const today = localToday("America/Costa_Rica");
  const guest = `Hoy Ficticio ${Date.now()}`;
  const reception = await signedIn(USERS.reception);
  const created = await reception.service.createReservation({
    idempotencyKey: newKey("hoy"),
    source: "phone",
    guest: { fullName: guest, email: "hoy@example.test" },
    items: [stay(TYPES.suite, today, addDays(today, 2))],
  });
  expect(created.status).toBe("ok");
  if (created.status !== "ok") return;

  await page.goto("/ingresar");
  await page.getByLabel("Correo electrónico").fill(USERS.reception);
  await page.getByLabel("Contraseña").fill(PASSWORD);
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page).toHaveURL(/\/hoy/);

  await expect(page.getByTestId("count-llegadas")).toBeVisible();
  const row = page.getByRole("row", { name: new RegExp(guest) });
  await expect(row).toBeVisible();
  await expect(row).toContainText("2 noches");

  await page.getByTestId("count-salidas").click();
  await expect(page).toHaveURL(/vista=salidas/);
  await expect(page.getByRole("row", { name: new RegExp(guest) })).toHaveCount(0);

  await page.getByTestId("count-llegadas").click();
  await page.getByRole("link", { name: `Entrada: ${guest}` }).click();
  await expect(page).toHaveURL(new RegExp(`/reservas/${created.data.reservationId}/estadia`));
});
