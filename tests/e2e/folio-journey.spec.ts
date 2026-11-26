// P07 browser journeys: folio charges/payments, owner reversal, server-side denial after a
// revoked grant, and explicit import reconciliation. Fictional local data only.
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { addDays, localToday } from "../../src/contracts/dates";
import { createFinanceService } from "../../src/modules/finance";
import { newKey, signedIn, stay, TYPES, USERS } from "../integration/helpers";

const PASSWORD = "Demo-Posada-2026";
const today = localToday("America/Costa_Rica");

let db: pg.Pool;
let code: string;
let reservationId: string;

async function createBooking(offset: number) {
  const reception = await signedIn(USERS.reception);
  const arrival = addDays(today, offset);
  const created = await reception.service.createReservation({
    idempotencyKey: newKey("e2e-folio"),
    source: "phone",
    guest: { fullName: "Huésped Ficticio Folio", email: "folio@example.test" },
    items: [stay(TYPES.standard, arrival, addDays(arrival, 2))],
  });
  if (created.status !== "ok") throw new Error(JSON.stringify(created));
  const detail = await reception.service.getReservation(created.data.reservationId);
  if (detail.status !== "ok") throw new Error(JSON.stringify(detail));
  return { id: detail.data.id, code: detail.data.code };
}

async function signIn(page: Page, email: string = USERS.reception) {
  await page.goto("/ingresar");
  await page.getByLabel("Correo electrónico").fill(email);
  await page.getByLabel("Contraseña").fill(PASSWORD);
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page).toHaveURL(/\/hoy/);
}

const folio = (page: Page) => page.locator('[data-testid="folio"][data-currency="USD"]');
const balance = (page: Page) => page.locator('[data-testid="folio-balance"][data-currency="USD"]');

async function post(
  page: Page,
  kind: string,
  amount: string,
  description: string,
  reason: string,
  method?: string,
) {
  const form = page.getByRole("form", { name: "Registrar movimiento en folio USD" });
  await form.getByLabel("Tipo de movimiento").selectOption(kind);
  await form.getByLabel("Monto (USD)").fill(amount);
  if (method) await form.getByLabel("Medio").selectOption(method);
  await form.getByLabel("Descripción").fill(description);
  await form.getByLabel("Motivo").fill(reason);
  await form.getByRole("button", { name: "Registrar movimiento" }).click();
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  db = new pg.Pool({ connectionString: process.env.POSADA_LOCAL_DB_URL, max: 1 });
  await db.query("delete from public.membership_grants where permission = 'finance.reverse'");
  ({ id: reservationId, code } = await createBooking(120));
});
test.afterAll(async () => {
  await db?.query("delete from public.membership_grants where permission = 'finance.reverse'");
  await db?.end();
});

test("reception finds the folio, posts a charge and a partial cash payment", async ({ page }) => {
  await signIn(page);
  await page
    .getByRole("navigation", { name: "Principal" })
    .getByRole("link", { name: "Cobros y saldos" })
    .click();
  await expect(page.getByRole("heading", { name: "Folios y saldos" })).toBeVisible();
  await page.getByLabel("Código, nombre, correo o teléfono").fill(code);
  await page.getByRole("button", { name: "Buscar cuenta" }).click();
  await page.getByRole("link", { name: `Ver cuenta de reserva → ${code}` }).click();
  await expect(page.getByTestId("reservation-code")).toHaveText(code);
  await expect(balance(page)).toHaveAttribute("data-state", "settled");

  // Reception cannot see adjustment/refund kinds or reversal controls.
  const kinds = folio(page).getByLabel("Tipo de movimiento").locator("option");
  await expect(kinds).toHaveText([
    "Cargo (aumenta el saldo)",
    "Impuesto (aumenta el saldo)",
    "Pago recibido (disminuye el saldo)",
  ]);

  // Invalid decimals are rejected in Spanish and the typed values are kept.
  await post(page, "charge", "240,555", "Noche ficticia", "Tarifa acordada");
  await expect(page.getByTestId("finance-outcome")).toContainText("como máximo 2 decimales");
  await expect(folio(page).getByLabel("Descripción")).toHaveValue("Noche ficticia");

  await post(page, "charge", "240,00", "Noche ficticia", "Tarifa acordada");
  await expect(page.getByTestId("finance-result")).toHaveText("Cargo registrado.");
  await expect(balance(page)).toHaveAttribute("data-minor", "24000");
  await expect(balance(page)).toHaveAttribute("data-state", "outstanding");

  await post(page, "payment", "100", "Abono en recepción", "Pago parcial", "cash");
  await expect(page.getByTestId("finance-result")).toContainText("Pago registrado");
  await expect(balance(page)).toHaveAttribute("data-minor", "14000");
  await expect(balance(page)).toContainText("USD 140,00");
  await expect(balance(page)).toContainText("Saldo pendiente");
  await expect(page.getByTestId("ledger-entry")).toHaveCount(2);
  await expect(page.getByTestId("ledger-entry").first()).toContainText("(usted)");
  await expect(page.getByTestId("reverse-unavailable")).toBeVisible();
  await expect(page.getByText("Revertir", { exact: true })).toHaveCount(0);
});

test("a revoked reversal grant is denied server-side with a Spanish outcome", async ({ page }) => {
  const { rows } = await db.query<{ id: string }>(
    `select m.id from public.memberships m join auth.users u on u.id = m.user_id
     where u.email = $1`,
    [USERS.reception],
  );
  await db.query(
    "insert into public.membership_grants (membership_id, permission) values ($1, 'finance.reverse')",
    [rows[0]!.id],
  );
  await signIn(page);
  await page.goto(`/folios/reserva/${reservationId}`);
  const charge = page.locator('[data-testid="ledger-entry"][data-kind="charge"]');
  await charge.getByText("Revertir", { exact: true }).click();
  await charge.getByLabel("Motivo de la reversión").fill("Intento tras perder el permiso");
  // The owner revokes the grant while the page is open.
  await db.query("delete from public.membership_grants where permission = 'finance.reverse'");
  await charge.getByRole("button", { name: "Confirmar reversión" }).click();
  await expect(charge.getByTestId("finance-outcome")).toHaveAttribute(
    "data-code",
    "permission_denied",
  );
  await expect(charge.getByTestId("finance-outcome")).toContainText("No tiene permiso");
  await page.reload();
  await expect(page.getByTestId("ledger-entry")).toHaveCount(2);
  await expect(balance(page)).toHaveAttribute("data-minor", "14000");
});

test("the owner reverses the charge; the original stays and the balance becomes a credit", async ({
  page,
}) => {
  await signIn(page, USERS.owner);
  await page.goto(`/folios/reserva/${reservationId}`);
  const charge = page.locator('[data-testid="ledger-entry"][data-kind="charge"]');
  await charge.getByText("Revertir", { exact: true }).click();
  await charge.getByRole("button", { name: "Confirmar reversión" }).click();
  // Reason is required (browser validation keeps the form open without a reason).
  await expect(page.getByTestId("finance-result")).toHaveCount(0);
  await charge.getByLabel("Motivo de la reversión").fill("Tarifa cargada a la reserva equivocada");
  await charge.getByRole("button", { name: "Confirmar reversión" }).click();
  await expect(page.getByTestId("finance-result")).toContainText("Movimiento revertido");

  await expect(page.getByTestId("ledger-entry")).toHaveCount(3);
  await expect(charge).toHaveAttribute("data-reversed", "true");
  await expect(charge.getByText("Revertir", { exact: true })).toHaveCount(0);
  const reversal = page.locator('[data-testid="ledger-entry"][data-kind="reversal"]');
  await expect(reversal).toHaveAttribute("data-minor", "-24000");
  await expect(reversal).toContainText("Revierte: Noche ficticia");
  await expect(reversal).toContainText("Motivo: Tarifa cargada a la reserva equivocada");
  await expect(balance(page)).toHaveAttribute("data-state", "credit");
  await expect(balance(page)).toContainText("USD −100,00");
  await expect(balance(page)).toContainText("Crédito a favor del huésped");
});

test("owner reconciles imported evidence only with the exact reported balance", async ({
  page,
}) => {
  const booking = await createBooking(130);
  const owner = await signedIn(USERS.owner);
  const evidence = await createFinanceService(owner.client, owner.actor).recordImportSummary({
    idempotencyKey: newKey("e2e-import"),
    reservationId: booking.id,
    currency: "USD",
    source: "cloudbeds-xlsx",
    sourceReference: `FICT-E2E-${crypto.randomUUID().slice(0, 8)}`,
    sourceStatus: "checked_out",
    totalMinor: "30000",
    paidMinor: "10000",
    reportedBalanceMinor: "-1500",
  });
  expect(evidence.status).toBe("ok");

  // Reception sees the pending evidence but cannot reconcile it.
  await signIn(page);
  await page.goto(`/folios/reserva/${booking.id}`);
  await expect(page.getByTestId("finance-status")).toHaveAttribute("data-unreconciled", "true");
  await expect(balance(page)).toHaveAttribute("data-state", "unreconciled");
  await expect(page.getByTestId("reconcile-unavailable")).toBeVisible();

  await page.context().clearCookies();
  await signIn(page, USERS.owner);
  await page.goto(`/folios/reserva/${booking.id}`);
  const form = page.getByRole("form", { name: "Conciliar saldo importado" });
  await form.getByLabel("Moneda confirmada").selectOption("USD");
  // Total minus paid (200,00) is not the reported balance and is refused.
  await form.getByLabel("Saldo inicial confirmado").fill("200,00");
  await form.getByLabel("Motivo").fill("Revisado contra el reporte ficticio");
  await form.getByRole("checkbox").check();
  await form.getByRole("button", { name: "Conciliar y registrar saldo inicial" }).click();
  await expect(form.getByTestId("finance-outcome")).toHaveAttribute(
    "data-code",
    "reported_balance_mismatch",
  );
  await form.getByLabel("Saldo inicial confirmado").fill("-15,00");
  await form.getByRole("button", { name: "Conciliar y registrar saldo inicial" }).click();
  await expect(page.getByTestId("finance-result")).toContainText("conciliado");
  await expect(page.getByTestId("finance-status")).toHaveAttribute("data-unreconciled", "false");
  await expect(page.getByTestId("import-summary")).toHaveAttribute("data-state", "reconciled");
  await expect(page.getByTestId("ledger-entry")).toContainText("saldo inicial importado");
  await expect(balance(page)).toHaveAttribute("data-minor", "-1500");
  await expect(balance(page)).toHaveAttribute("data-state", "credit");
});
