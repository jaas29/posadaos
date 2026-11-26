import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { addDays, localToday } from "../../src/contracts/dates";
import { standardRows, workbookFromRows, type FixtureRow } from "../fixtures/cloudbeds-xlsx";
import { adminDb, USERS, VOLCAN } from "../integration/helpers";

const evidence = "docs/design/redesign-2026-11-15/implementation/RD08";
async function signIn(page: Page, email = USERS.owner) {
  await page.goto("/ingresar");
  await page.getByLabel("Correo electrónico").fill(email);
  await page.getByLabel("Contraseña").fill("Demo-Posada-2026");
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page).toHaveURL(/\/hoy/);
}
async function capture(page: Page, name: string) {
  await page.waitForLoadState("load");
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
  await expect(page.getByRole("main").getByText("Cargando…", { exact: true })).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: `${evidence}/${name}.png`, fullPage: true });
}
async function verify(page: Page) {
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(
    true,
  );
  const result = await new AxeBuilder({ page }).analyze();
  expect(
    result.violations.map((v) => ({ id: v.id, targets: v.nodes.map((n) => n.target) })),
  ).toEqual([]);
}
async function viewports(page: Page, name: string) {
  for (const width of [1440, 1366, 1024, 390, 320]) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 768 });
    await verify(page);
    await capture(page, `${name}-${width}`);
  }
}
async function upload(page: Page, rows: FixtureRow[]) {
  await page.goto("/importar");
  await page.getByLabel("Reporte de reservas (.xlsx)").setInputFiles({
    name: "RD08-ficcion.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: workbookFromRows(rows),
  });
  await page.getByRole("button", { name: "Ver vista previa" }).click();
  await expect(page).toHaveURL(/\/vista-previa\?token=/);
}

test.describe.configure({ mode: "serial" });
test("all import routes preserve exact evidence, review order and owner form recovery", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const db = adminDb();
  await mkdir(evidence, { recursive: true });
  try {
    await signIn(page);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/importar");
    await viewports(page, "after-upload");
    await page.getByLabel("Reporte de reservas (.xlsx)").setInputFiles({
      name: "invalido.xlsx",
      mimeType: "application/octet-stream",
      buffer: Buffer.from("archivo ficticio invalido"),
    });
    await page.getByRole("button", { name: "Ver vista previa" }).click();
    await expect(page.getByTestId("import-outcome")).toBeFocused();
    await expect(page.getByTestId("import-outcome")).not.toBeEmpty();
    await capture(page, "after-upload-invalid-320");
    const rows = standardRows(
      addDays(localToday("America/Costa_Rica"), 850),
      `RD08-${Date.now()}-`,
    );
    rows[0]!.name =
      "María Fernanda Ficticia Rodríguez Villalobos de los Ángeles y Julián Antonio de la Cruz Hernández";
    rows[0]!.total = "90071992547409.93";
    rows[0]!.paid = "0.00";
    rows[0]!.balance = "90071992547409.93";
    rows[9] = { ...rows[0]! };
    rows[4]!.total = null;
    rows[4]!.paid = null;
    rows[4]!.balance = null;
    const before = await db.query(
      "select count(*) from public.import_batches where property_id=$1",
      [VOLCAN],
    );
    await upload(page, rows);
    await expect(page.getByTestId("preview-row").first()).toHaveAttribute(
      "data-outcome",
      "quarantined",
    );
    await expect(page.getByTestId("count-rows")).toHaveText("10");
    await expect(page.getByTestId("currency-guard")).toContainText("Moneda sin confirmar");
    const after = await db.query(
      "select count(*) from public.import_batches where property_id=$1",
      [VOLCAN],
    );
    expect(after.rows[0].count).toBe(before.rows[0].count);
    await viewports(page, "after-preview-unknown");
    const tableRegion = page.getByRole("region", { name: /^Vista previa ·/ });
    await tableRegion.focus();
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => tableRegion.evaluate((node) => node.scrollLeft)).toBeGreaterThan(0);
    await tableRegion.evaluate((node) => node.scrollTo({ left: node.scrollWidth }));
    await capture(page, "after-preview-table-right-320");
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.getByLabel("Moneda de los montos del archivo").selectOption("USD");
    await page.getByRole("button", { name: "Actualizar vista previa" }).click();
    await expect(page.locator(`[data-source-id="${rows[1]!.id}"]`)).toContainText("USD −50,00");
    await expect(
      page.locator(
        `[data-testid="preview-row"][data-source-id="${rows[0]!.id}"][data-outcome="new"]`,
      ),
    ).toContainText("USD 90 071 992 547 409,93");
    await expect(page.locator(`[data-source-id="${rows[4]!.id}"]`)).toContainText("No reportado");
    await capture(page, "after-preview-currency-1366");
    await page.getByRole("button", { name: "Aplicar importación" }).click();
    await expect(page).toHaveURL(/\/importar\/lotes\//);
    await expect(page.getByTestId("batch-created")).toHaveText("5");
    await expect(page.getByTestId("batch-quarantined")).toHaveText("4");
    await viewports(page, "after-batch");
    await page.getByRole("link", { name: "Conciliar saldos importados" }).click();
    await viewports(page, "after-reconcile");
    const candidate = page.locator(
      `[data-testid="reconcile-candidate"][data-source-id="${rows[1]!.id}"]`,
    );
    await candidate.getByLabel("Saldo inicial confirmado").fill("-49.00");
    await candidate.getByLabel("Motivo", { exact: true }).fill("Revisión de crédito ficticio");
    await candidate.getByRole("checkbox").check();
    await candidate.getByRole("button", { name: "Conciliar y registrar saldo inicial" }).click();
    await expect(candidate.getByTestId("import-outcome")).toBeFocused();
    await expect(candidate.getByLabel("Saldo inicial confirmado")).toHaveValue("-49.00");
    await expect(candidate.getByLabel("Motivo", { exact: true })).toHaveValue(
      "Revisión de crédito ficticio",
    );
    await verify(page);
    await capture(page, "after-reconcile-error-320");
    await candidate.getByLabel("Saldo inicial confirmado").fill("importe inválido");
    await candidate.getByRole("button", { name: "Conciliar y registrar saldo inicial" }).click();
    await expect(candidate.getByTestId("import-outcome")).toBeFocused();
    await candidate.getByTestId("import-outcome").getByRole("link").press("Enter");
    await expect(candidate.getByLabel("Saldo inicial confirmado")).toBeFocused();
    await candidate.getByLabel("Saldo inicial confirmado").fill("-50.00");
    await candidate.getByRole("button", { name: "Conciliar y registrar saldo inicial" }).click();
    await expect(page.getByTestId("reconcile-result")).toContainText("Saldo conciliado");
    await expect(candidate).toHaveCount(0);
    // Replaying the workbook creates no additional bookings. Changed evidence remains explicit.
    await upload(page, rows);
    await expect(page.getByTestId("count-new")).toHaveText("0");
    await expect(page.getByTestId("count-existing")).toHaveText("5");
    rows[0]!.name += " · Corrección del archivo";
    rows[9] = { ...rows[0]! };
    await upload(page, rows);
    // A newer export updates the imported reservation; the preview shows before -> after.
    await expect(page.getByTestId("count-updates")).toHaveText("1");
    const updateRow = page.getByTestId("preview-row").first();
    await expect(updateRow).toHaveAttribute("data-outcome", "update");
    await expect(updateRow.getByTestId("row-diff")).toContainText("Corrección del archivo");
    await capture(page, "after-preview-changed-320");
    const expiredToken = new URL(page.url()).searchParams.get("token");
    await db.query(
      "update private.import_uploads set expires_at=now()-interval '1 second' where token=$1",
      [expiredToken],
    );
    await page.reload();
    await expect(page.getByRole("main").getByRole("alert")).toContainText("vista previa");
    await capture(page, "after-preview-expired-320");
    await page.goto("/importar/lotes/00000000-0000-4000-8000-000000000000");
    await expect(page.getByRole("main").getByRole("alert")).toBeVisible();
    await capture(page, "after-batch-missing-320");
  } finally {
    await db.end();
  }
});

test("channel diagnostics disclose advanced controls and keep unknown delivery and read failure explicit", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const db = adminDb();
  await mkdir(evidence, { recursive: true });
  try {
    await signIn(page);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/canales");
    await viewports(page, "after-channels");
    await db.query(
      `insert into public.channel_jobs(property_id,direction,provider,account_ref,kind,dedupe_key,payload_version,payload_hash,correlation_id,retry_safety,state,max_attempts,prior_outcome_unknown,last_error_message)
      values($1,'outbound','booking','demo-volcan-booking','message.send',$2,1,$3,'rd08-fictional','reconcile_first','needs_reconciliation',5,true,'No se conoce el resultado del envío ficticio.') returning id`,
      [VOLCAN, `RD08-${Date.now()}`, "a".repeat(64)],
    );
    await db.query(
      `insert into public.channel_jobs(property_id,direction,provider,account_ref,kind,dedupe_key,payload_version,payload_hash,correlation_id,retry_safety,state,max_attempts,last_error_message)
      values($1,'outbound','booking','demo-volcan-booking','inventory.publish',$2,1,$3,'rd08-fictional','provider_idempotent','failed',5,'Falló la publicación ficticia; requiere revisión.')`,
      [VOLCAN, `RD08-failed-${Date.now()}`, "b".repeat(64)],
    );
    await db.query(
      `insert into public.channel_jobs(property_id,direction,provider,account_ref,kind,dedupe_key,payload_version,payload_hash,correlation_id,retry_safety,state,max_attempts,lease_token,lease_expires_at)
      values($1,'outbound','booking','demo-volcan-booking','rates.publish',$2,1,$3,'rd08-fictional','provider_idempotent','leased',5,gen_random_uuid(),now()+interval '1 hour')`,
      [VOLCAN, `RD08-leased-${Date.now()}`, "c".repeat(64)],
    );
    await page.goto("/canales/booking");
    const unknown = page
      .locator('[data-testid="attention-job"][data-state="needs_reconciliation"]')
      .filter({ hasText: "No se conoce el resultado del envío ficticio." });
    await expect(unknown).toContainText("no reenviar automáticamente");
    await expect(unknown.getByRole("button", { name: "Reintentar", exact: true })).toHaveCount(0);
    await expect(page.getByTestId("job-counts").locator('[data-state="leased"]')).toHaveAttribute(
      "data-count",
      "1",
    );
    await expect(page.locator('[data-testid="attention-job"][data-state="failed"]')).toContainText(
      "Falló la publicación ficticia",
    );
    await viewports(page, "after-provider");
    await page
      .getByText("Configuración avanzada y sincronización del canal", { exact: true })
      .focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("config-form")).toBeVisible();
    await verify(page);
    await capture(page, "after-provider-advanced-320");
    await page.getByText("Editar mapeo de productos", { exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("mapping-form")).toBeVisible();
    await verify(page);
    await capture(page, "after-provider-mapping-320");
    await db.query("revoke select on public.ota_channel_settings from authenticated");
    try {
      await page.goto("/canales");
      await expect(page.getByTestId("channel-card-booking")).toContainText(
        "Los recuentos no están disponibles",
      );
      await expect(page.getByTestId("channel-card-booking")).not.toContainText(
        "Requieren atención (hasta 50): 0",
      );
      await verify(page);
      await capture(page, "after-channels-failed-read-320");
      await page.goto("/canales/booking");
      await expect(page.getByRole("main").getByRole("alert")).toContainText("No se pudo leer");
      await verify(page);
      await capture(page, "after-provider-failed-read-320");
    } finally {
      await db.query("grant select on public.ota_channel_settings to authenticated");
    }
    await db.query("delete from public.channel_jobs where correlation_id='rd08-fictional'");
    await db.query("revoke select on public.import_batches from authenticated");
    try {
      await page.goto("/importar");
      await expect(page.getByRole("main").getByRole("alert")).toBeVisible();
      await expect(page.getByText("Todavía no se ha aplicado ninguna importación.")).toHaveCount(0);
      await verify(page);
      await capture(page, "after-history-failed-read-320");
    } finally {
      await db.query("grant select on public.import_batches to authenticated");
    }
  } finally {
    await db.end();
  }
});
