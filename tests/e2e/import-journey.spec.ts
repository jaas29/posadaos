// P16 browser journey: owner uploads a fictional Cloudbeds workbook, previews (currency
// guard, quarantine, duplicates), confirms currency, applies, then reconciles one summary.
import { expect, test, type Page } from "@playwright/test";
import { addDays, localToday } from "../../src/contracts/dates";
import { standardRows, workbookFromRows } from "../fixtures/cloudbeds-xlsx";
import { USERS } from "../integration/helpers";

const PASSWORD = "Demo-Posada-2026";
const base = addDays(localToday("America/Costa_Rica"), 700);
const prefix = `E${Date.now().toString(36).toUpperCase()}-`;

async function signIn(page: Page, email: string) {
  await page.goto("/ingresar");
  await page.getByLabel("Correo electrónico").fill(email);
  await page.getByLabel("Contraseña").fill(PASSWORD);
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page).toHaveURL(/\/hoy/);
}

test.describe.configure({ mode: "serial" });

test("reception does not see or use the import screen", async ({ page }) => {
  await signIn(page, USERS.reception);
  const nav = page.getByRole("navigation", { name: "Principal" });
  await expect(nav.getByRole("link", { name: "Calendario" })).toBeVisible();
  await expect(nav.getByRole("link", { name: "Datos de Cloudbeds" })).toHaveCount(0);
  await page.goto("/importar");
  await expect(page.getByText("Solo un propietario/a con permiso de migración")).toBeVisible();
});

test("owner previews, applies and reconciles a Cloudbeds import", async ({ page }) => {
  await signIn(page, USERS.owner);
  await page
    .getByRole("navigation", { name: "Principal" })
    .getByRole("link", { name: "Datos de Cloudbeds" })
    .click();
  await expect(
    page.getByRole("heading", { name: "Importar reservas desde Cloudbeds" }),
  ).toBeVisible();

  await page.getByLabel("Reporte de reservas (.xlsx)").setInputFiles({
    name: "reservas-ficticias.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: workbookFromRows(standardRows(base, prefix)),
  });
  await page.getByRole("button", { name: "Ver vista previa" }).click();
  await expect(page).toHaveURL(/\/importar\/vista-previa\?token=/);

  // Preview: nothing written; currency guard visible; quarantine and duplicates explained.
  await expect(page.getByTestId("count-rows")).toHaveText("10");
  await expect(page.getByTestId("count-new")).toHaveText("5");
  await expect(page.getByTestId("count-duplicates")).toHaveText("1");
  await expect(page.getByTestId("count-quarantined")).toHaveText("4");
  await expect(page.getByTestId("count-pending-currency")).toHaveText("5");
  await expect(page.getByTestId("currency-guard")).toContainText("Moneda sin confirmar");
  const combined = page.locator(`[data-testid="preview-row"][data-source-id="${prefix}0006"]`);
  await expect(combined).toHaveAttribute("data-outcome", "quarantined");
  await expect(combined).toContainText("no se asignan habitaciones automáticamente");
  await expect(
    page.locator(`[data-testid="preview-row"][data-source-id="${prefix}0008"]`),
  ).toContainText("Falta «Fecha de llegada»");

  // Confirm the currency explicitly and refresh the preview.
  await page.getByLabel("Moneda de los montos del archivo").selectOption("USD");
  await page.getByRole("button", { name: "Actualizar vista previa" }).click();
  await expect(page.getByTestId("count-financial")).toHaveText("5");
  await expect(page.getByTestId("currency-guard")).toHaveCount(0);
  const credit = page.locator(`[data-testid="preview-row"][data-source-id="${prefix}0002"]`);
  await expect(credit).toContainText("Saldo: USD −50,00");

  await page.getByRole("button", { name: "Aplicar importación" }).click();
  await expect(page).toHaveURL(/\/importar\/lotes\//);
  await expect(page.getByTestId("import-result")).toContainText("una sola transacción");
  await expect(page.getByTestId("batch-created")).toHaveText("5");
  await expect(page.getByTestId("batch-quarantined")).toHaveText("4");
  await expect(page.getByTestId("batch-summaries")).toHaveText("5");

  // History lists the batch with counts.
  await page.getByRole("link", { name: "Historial" }).click();
  await expect(page.getByTestId("batch-row").first()).toContainText("reservas-ficticias.xlsx");

  // Reconcile the overpaid reservation: the opening balance stays negative (credit).
  await page.getByRole("link", { name: "Conciliar saldos importados" }).click();
  const candidate = page.locator(
    `[data-testid="reconcile-candidate"][data-source-id="${prefix}0002"]`,
  );
  await expect(candidate.getByTestId("reported-balance")).toHaveText("USD −50,00");
  await candidate.getByLabel("Saldo inicial confirmado").fill("-50.00");
  await candidate.getByLabel("Motivo").fill("Crédito a favor según reporte importado");
  await candidate.getByRole("checkbox").check();
  await candidate.getByRole("button", { name: "Conciliar y registrar saldo inicial" }).click();
  await expect(page.getByTestId("reconcile-result")).toContainText("Saldo conciliado");
  await expect(
    page.locator(`[data-testid="reconcile-candidate"][data-source-id="${prefix}0002"]`),
  ).toHaveCount(0);
  await expect(
    page.locator(`[data-testid="reconcile-candidate"][data-source-id="${prefix}0001"]`),
  ).toBeVisible();
});
