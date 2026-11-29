import { expect, test, type Page } from "@playwright/test";
import { bookingToEvent } from "../../src/modules/channels/nestiz/mapping";
import { createImportService } from "../../src/modules/migration";
import { standardRows, workbookFromRows } from "../fixtures/cloudbeds-xlsx";
import { adminDb, newKey, PASSWORD, USERS, VOLCAN } from "../integration/helpers";
import { night, owner } from "../integration/ota-support";

async function signIn(page: Page, email: string) {
  await page.goto("/ingresar");
  await page.getByLabel("Correo electrónico").fill(email);
  await page.getByLabel("Contraseña").fill(PASSWORD);
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page).toHaveURL(/\/hoy/);
}

test("the owner previews and links a switch delivery while reception cannot review it", async ({
  page,
}) => {
  const sql = adminDb();
  const path = "/canales/nestiz/cambio";
  const account = "nestiz-e2e-switch";
  const bookingId = newKey("switch-ui");
  const arrival = night(405);
  const imported = standardRows(arrival, "CB-E2E-CAMBIO-")[0]!;
  const event = bookingToEvent({
    id: bookingId,
    listing_id: "lst_ficticia_revision",
    platform: "expedia",
    status: "confirmed",
    arrival: night(406),
    departure: night(408),
    guest: { name: "Sol Lucia Ensayo" },
    adults: 2,
    children: 0,
    rooms: 1,
    revision: 1,
    ota_reservation_code: "OTA-FICTICIA-CAMBIO",
  })!;
  try {
    const { actor, client } = await owner();
    const imports = createImportService(client, actor);
    const staged = await imports.stage(
      "cambio-e2e.xlsx",
      workbookFromRows([
        { ...imported, name: "Lucía Ensáyo Sol", source: "Expedia (Hotel Collect)" },
      ]),
    );
    if (staged.status !== "ok") throw new Error(staged.message);
    expect(
      (
        await imports.apply(
          staged.data.token,
          { currency: "USD", categoryMap: {} },
          newKey("switch-ui-import"),
        )
      ).status,
    ).toBe("ok");
    await sql.query(
      `insert into public.channel_accounts (property_id, channel, provider, account_ref, enabled)
       values ($1, 'nestiz', 'nestiz', $2, true)`,
      [VOLCAN, account],
    );
    // A delivery received before the window failed product mapping. Starting must
    // keep it available for review even if the provider never sends it again.
    await sql.query("select public.ota_ingest_reservation($1, 'nestiz', $2, $3, $4::jsonb)", [
      VOLCAN,
      account,
      newKey("switch-ui-delivery"),
      JSON.stringify(event),
    ]);

    await signIn(page, USERS.reception);
    await page.goto(path);
    await expect(page.getByRole("main").getByRole("alert")).toHaveText(
      "Solo el propietario puede gestionar la ventana de cambio.",
    );
    await expect(page.getByText("OTA-FICTICIA-CAMBIO")).toHaveCount(0);

    await page.context().clearCookies();
    await signIn(page, USERS.owner);
    await page.goto("/canales/nestiz");
    await page.getByRole("link", { name: "Ventana de cambio" }).click();
    await page.getByRole("link", { name: "Vista previa" }).click();
    const preview = page.getByRole("region", { name: "Vista previa sin cambios" });
    await expect(preview.getByText("OTA-FICTICIA-CAMBIO")).toBeVisible();
    await expect(preview.getByText(imported.id, { exact: true })).toBeVisible();
    await expect(page.getByText("Sin iniciar", { exact: true })).toBeVisible();

    const window = page.getByRole("region", { name: "Ventana de cambio" });
    await window.getByLabel("Motivo").fill("Inicio de la prueba ficticia");
    await window.getByRole("button", { name: "Iniciar ventana" }).click();
    await expect(page.getByText("Ventana de cambio iniciada.", { exact: true })).toBeVisible();
    await expect(window.getByRole("button", { name: "Finalizar ventana" })).toBeDisabled();
    const review = page.getByRole("region", { name: "Revisión de reservas" });
    await expect(review.getByRole("heading", { name: "Entrega del canal" })).toBeVisible();
    await expect(review.getByRole("heading", { name: "Reservas en PosadaOS" })).toBeVisible();
    await expect(review.getByText(/Diferencias en Fechas/)).toBeVisible();
    await review.getByLabel("Motivo").fill("Confirmé el código con el canal");
    await review.getByRole("button", { name: "Vincular con esta reserva" }).click();
    await expect(
      page.getByText("Reserva vinculada. Se conservaron los datos de PosadaOS.", { exact: true }),
    ).toBeVisible();
    await expect(review.getByText("Vinculada con diferencias")).toBeVisible();
    const { rows } = await sql.query(
      `select r.source_reference, s.arrival::text from public.ota_reservation_links l
       join public.reservations r on r.id = l.reservation_id
       join public.stay_items s on s.reservation_id = r.id and s.removed_at is null
       where l.provider = 'nestiz' and l.external_reservation_id = $1`,
      [bookingId],
    );
    expect(rows).toEqual([{ source_reference: imported.id, arrival }]);

    await window.getByLabel("Motivo").fill("Revisión ficticia completa");
    await window.getByRole("button", { name: "Finalizar ventana" }).click();
    await expect(page.getByText("Finalizada", { exact: true })).toBeVisible();
  } finally {
    await sql.query(
      "delete from private.channel_switch_bookings where provider = 'nestiz' and external_id = $1",
      [bookingId],
    );
    await sql.query(
      `delete from private.channel_switch_windows w where w.provider = 'nestiz'
      and w.property_id = $1 and not exists (select 1 from private.channel_switch_bookings b where b.window_id = w.id)`,
      [VOLCAN],
    );
    await sql.query(
      "delete from public.ota_reservation_conflicts where provider = 'nestiz' and external_reservation_id = $1",
      [bookingId],
    );
    await sql.query(
      "delete from public.channel_accounts where provider = 'nestiz' and account_ref = $1",
      [account],
    );
    await sql.end();
  }
});
