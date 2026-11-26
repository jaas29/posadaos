// The owner presses "Sincronizar con Cloudbeds" against the FAKE server; a stay appears on Hoy as
// read-only; reception cannot sync. Nothing contacts Cloudbeds. Fictional data.
import { expect, test, type Page } from "@playwright/test";
import { signedIn, USERS, VOLCAN } from "../integration/helpers";
import { readInventorySource } from "../../src/modules/cloudbeds/source";
import { addDays, localToday } from "../../src/contracts/dates";
import { fakeReservation, startFakeCloudbeds } from "../fixtures/cloudbeds-fake";

const PASSWORD = "Demo-Posada-2026";

async function signIn(page: Page, email: string) {
  await page.goto("/ingresar");
  await page.getByLabel("Correo electrónico").fill(email);
  await page.getByLabel("Contraseña").fill(PASSWORD);
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page).toHaveURL(/\/hoy/);
}

test("owner syncs, the stay shows read-only, reception cannot sync", async ({ browser, page }) => {
  const today = localToday("America/Costa_Rica");
  const guest = `Cloudbeds Ficticio ${Date.now()}`;
  const fake = await startFakeCloudbeds(
    [
      fakeReservation({
        reservationID: `CB-${Date.now()}`,
        guestName: guest,
        startDate: today,
        endDate: addDays(today, 2),
        roomName: "VILLA 9",
        roomTypeName: "Villa",
        balance: 75,
      }),
    ],
    3197,
  );
  try {
    await signIn(page, "propietaria@demo-volcan.test");
    await page.getByText("Fuente de inventario:").click();
    await page.getByRole("combobox", { name: "Fuente", exact: true }).selectOption("cloudbeds");
    await page.getByLabel("Motivo", { exact: true }).fill("Conciliación ficticia para prueba");
    await page.getByRole("checkbox", { name: /Confirmé inventario/ }).check();
    await page.getByRole("button", { name: "Guardar fuente" }).click();
    await expect(page.getByText("Fuente actualizada y registrada", { exact: false })).toBeVisible();
    await expect(page.getByText("Servidor de prueba")).toBeVisible();
    await page.getByRole("button", { name: "Sincronizar con Cloudbeds" }).click();
    await expect(page.getByTestId("cloudbeds-outcome")).toContainText("Listo");

    const row = page.getByRole("row", { name: new RegExp(guest) });
    await expect(row).toContainText("VILLA 9");
    await expect(row).toContainText("Desde Cloudbeds");
    await expect(row).toContainText("Saldo desconocido");
    const requestsAfterSync = fake.requests.length;
    await row.getByRole("link", { name: `Ver en modo lectura: ${guest}` }).click();
    await expect(page).toHaveURL(/\/cloudbeds\//);
    await expect(page.getByText("Solo lectura")).toBeVisible();
    await expect(page.getByRole("heading", { name: guest })).toBeVisible();
    await page.reload();
    await expect(page.getByRole("heading", { name: guest })).toBeVisible();
    expect(fake.requests.length).toBe(requestsAfterSync);

    await page.goto("/calendario");
    await expect(page.getByText("Sin verificar", { exact: true }).first()).toBeVisible();
    await expect(
      page.getByRole("main").getByRole("link", { name: "Nueva reserva", exact: true }),
    ).toHaveCount(0);
    if (process.env.POSADA_RATES_FIXTURE === "1") {
      await page.goto("/tarifas");
      await page
        .getByRole("region", { name: "Cotizar estadía" })
        .getByRole("button", { name: "Cotizar", exact: true })
        .click();
      await expect(page.getByTestId("quote-result")).toContainText(
        "Cloudbeds es la fuente de inventario",
      );
      await expect(page.getByTestId("quote-result")).not.toContainText("Total de la estadía");
    }
    await page.goto("/reportes");
    await expect(
      page.getByText("Modo acompañante: Cloudbeds es la fuente de inventario", { exact: false }),
    ).toBeVisible();
    await expect(page.getByText("Registros locales de PosadaOS", { exact: false })).toBeVisible();
    const reception = await (await browser.newContext()).newPage();
    await signIn(reception, "recepcion@demo-volcan.test");
    await expect(reception.getByRole("row", { name: new RegExp(guest) })).toBeVisible();
    await expect(reception.getByRole("button", { name: "Sincronizar con Cloudbeds" })).toHaveCount(
      0,
    );
  } finally {
    const session = await signedIn(USERS.owner);
    const source = await readInventorySource(session.client, VOLCAN);
    if (source.status === "ok" && source.data.mode === "cloudbeds") {
      const restored = await session.client.rpc("set_inventory_source", {
        p_property_id: VOLCAN,
        p_mode: "posadaos",
        p_expected_revision: source.data.revision,
        p_reason: "Fictional test cleanup",
        p_reconciled: true,
      });
      expect(restored.error).toBeNull();
    }
    await fake.close();
  }
});
