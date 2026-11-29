import { expect, test } from "@playwright/test";
import { bookingToEvent } from "../../src/modules/channels/nestiz/mapping";
import { adminDb, newKey, PASSWORD, USERS, VOLCAN } from "../integration/helpers";
import { startNestizFake } from "../integration/nestiz-fake";
import { night } from "../integration/ota-support";

test("reception follows the Hoy alert and the owner resolves the Nestiz conflict", async ({
  page,
}) => {
  const sql = adminDb();
  const fake = await startNestizFake();
  const account = "nestiz-e2e-conflicts";
  const listing = "lst_ficticio_sin_mapeo";
  fake.addListing(listing, 1);
  const booking = fake.otaBooking({
    listingId: listing,
    platform: "expedia",
    arrival: night(7),
    departure: night(9),
    adults: 2,
    children: 1,
    amount: 125,
  });
  const event = bookingToEvent({ ...booking, id: newKey("nz-e2e") })!;
  try {
    await sql.query(
      `insert into public.channel_accounts (property_id, channel, provider, account_ref, enabled)
       values ($1, 'nestiz', 'nestiz', $2, true)
       on conflict (provider, account_ref) do update set enabled = true`,
      [VOLCAN, account],
    );
    await sql.query("select public.ota_ingest_reservation($1, 'nestiz', $2, $3, $4::jsonb)", [
      VOLCAN,
      account,
      newKey("nz-e2e"),
      JSON.stringify(event),
    ]);

    await page.goto("/ingresar");
    await page.getByLabel("Correo electrónico").fill(USERS.reception);
    await page.getByLabel("Contraseña").fill(PASSWORD);
    await page.getByRole("button", { name: "Ingresar" }).click();
    await expect(page).toHaveURL(/\/hoy/);
    await page.getByRole("link", { name: /Ver conflictos de Nestiz/ }).click();
    await expect(page).toHaveURL(/\/canales\/nestiz#conflictos/);
    await expect(page.getByText("modo prueba (simulado)", { exact: true })).toBeVisible();
    const title = `Expedia · ${booking.ota_reservation_code}`;
    const conflict = page
      .getByRole("listitem")
      .filter({ has: page.getByRole("heading", { name: title }) });
    await expect(conflict).toContainText("Habitación o tarifa del canal sin mapeo");
    await expect(conflict).toContainText("2 adultos, 1 niño");
    await expect(conflict.getByRole("link", { name: "Ver calendario" })).toHaveAttribute(
      "href",
      new RegExp(`desde=${night(7)}`),
    );
    await expect(page.getByRole("button", { name: "Marcar como resuelta" })).toHaveCount(0);

    await page.context().clearCookies();
    await page.goto("/ingresar");
    await page.getByLabel("Correo electrónico").fill(USERS.owner);
    await page.getByLabel("Contraseña").fill(PASSWORD);
    await page.getByRole("button", { name: "Ingresar" }).click();
    await expect(page).toHaveURL(/\/hoy/);
    await page.goto("/canales");
    await page
      .getByTestId("channel-card-nestiz")
      .getByRole("link", { name: "Ver estado y conflictos" })
      .click();
    await expect(page.getByRole("heading", { name: "Preparar cambio a Nestiz" })).toBeVisible();
    await conflict.getByLabel("Motivo de resolución").fill("Huésped reubicado en la prueba");
    await conflict.getByRole("button", { name: "Marcar como resuelta" }).click();
    await expect(page.getByText("Conflicto marcado como resuelto.")).toBeVisible();
    await expect(page.getByRole("heading", { name: title })).toHaveCount(0);
    await page.goto("/hoy");
    await expect(page.getByRole("link", { name: /Ver conflictos de Nestiz/ })).toHaveCount(0);
  } finally {
    await sql.query(
      "delete from public.ota_reservation_conflicts where provider = 'nestiz' and external_reservation_id = $1",
      [event.externalReservationId],
    );
    await sql.query(
      "delete from public.channel_accounts where provider = 'nestiz' and account_ref = $1",
      [account],
    );
    await fake.close();
    await sql.end();
  }
});
