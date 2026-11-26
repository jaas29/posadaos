// P09 browser journeys: request a tour for a stay, supplier confirmation recorded manually
// with one folio charge under a double click, the printable itinerary, the decline path,
// cancellation without refund, owner-only reversal and property scoping. Fictional data.
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { mkdir } from "node:fs/promises";
import { addDays, localToday } from "../../src/contracts/dates";
import { createExperienceService } from "../../src/modules/experiences";
import { createFinanceService } from "../../src/modules/finance";
import { newKey, signedIn, stay, TYPES, USERS } from "../integration/helpers";

const PASSWORD = "Demo-Posada-2026";
const VOLCANO = "51000000-0000-4000-8000-000000000001";
const SIERRA_CLARA = "51000000-0000-4000-8000-000000000004";
const today = localToday("America/Costa_Rica");
const arrival = addDays(today, 150);

let db: pg.Pool;
let code: string;
let reservationId: string;
let bookingUrl: string;

async function signIn(page: Page, email: string = USERS.reception) {
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.context().clearCookies();
  await page.goto("/ingresar");
  await page.getByLabel("Correo electrónico").fill(email);
  await page.getByLabel("Contraseña").fill(PASSWORD);
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page).toHaveURL(/\/hoy/);
}

async function experienceCharges() {
  const { rows } = await db.query<{ n: string }>(
    `select count(*) as n from public.financial_entries e join public.folios f on f.id = e.folio_id
     where f.reservation_id = $1 and e.kind = 'charge' and e.source_reference like 'experiencia:%'`,
    [reservationId],
  );
  return Number(rows[0]!.n);
}

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  await mkdir("docs/design/redesign-2026-11-15/implementation/RD07", { recursive: true });
  db = new pg.Pool({ connectionString: process.env.POSADA_LOCAL_DB_URL, max: 1 });
  await db.query("delete from public.membership_grants where permission = 'finance.reverse'");
  const reception = await signedIn(USERS.reception);
  const created = await reception.service.createReservation({
    idempotencyKey: newKey("e2e-exp"),
    source: "phone",
    guest: { fullName: "Huésped Ficticio Itinerario", email: "itinerario@example.test" },
    items: [stay(TYPES.standard, arrival, addDays(arrival, 4))],
  });
  if (created.status !== "ok") throw new Error(JSON.stringify(created));
  reservationId = created.data.reservationId;
  const detail = await reception.service.getReservation(reservationId);
  if (detail.status !== "ok") throw new Error(JSON.stringify(detail));
  code = detail.data.code;
});
test.afterAll(async () => {
  await db?.end();
});

test("reception requests a tour; it stays visibly pending on the itinerary", async ({ page }) => {
  await signIn(page);
  await page
    .getByRole("navigation", { name: "Principal" })
    .getByRole("link", { name: "Experiencias" })
    .click();
  await expect(
    page.getByRole("heading", { name: "Experiencias: tours y traslados" }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Nueva solicitud" }).click();
  await page.getByLabel("Código, nombre, correo o teléfono").fill(code);
  await page.getByRole("button", { name: "Buscar reserva" }).click();
  await page.getByRole("link", { name: `Solicitar para ${code}` }).click();

  const form = page.getByRole("form", { name: "Solicitar experiencia" });
  await form.getByLabel("Tour o traslado").selectOption(VOLCANO);
  // Over the hotel's per-departure limit: Spanish database outcome, typed values kept.
  await form.getByLabel("Fecha del servicio").fill(addDays(arrival, 1));
  await form.getByLabel("Hora de inicio").fill("08:00");
  await form.getByLabel("Personas").fill("13");
  await form.getByRole("button", { name: "Registrar solicitud" }).click();
  await expect(page.getByTestId("exp-outcome")).toContainText("No hay cupo suficiente");
  await expect(form.getByLabel("Hora de inicio")).toHaveValue("08:00");
  await form.getByLabel("Personas").fill("2");
  await form.getByLabel("Fecha del servicio").fill(addDays(arrival, 1));
  await form.getByRole("button", { name: "Registrar solicitud" }).click();
  await expect(page.getByTestId("exp-result")).toContainText("Solicitud registrada");
  await expect(page.getByTestId("booking-status")).toHaveAttribute("data-status", "requested");
  await expect(page.getByTestId("booking-status")).toHaveText("Pendiente del proveedor");
  await expect(page.getByTestId("charge-state")).toHaveAttribute("data-state", "not_due");
  await expect(page.getByTestId("booking-total")).toHaveText("USD 130,00");
  bookingUrl = new URL(page.url()).pathname;

  await page.getByRole("link", { name: "Itinerario" }).click();
  const item = page.getByTestId("itinerary-item");
  await expect(item).toHaveCount(1);
  await expect(item).toHaveAttribute("data-status", "requested");
  await expect(item).toContainText("Pendiente de confirmación del proveedor");
  await expect(item).toContainText("Recogida: Recepción del hotel");
  expect(await experienceCharges()).toBe(0);
});

test("marking it confirmed by the supplier posts one folio charge despite a double click", async ({
  page,
}) => {
  await signIn(page);
  await page.goto(bookingUrl);
  const confirm = page.getByTestId("confirm-form");
  await confirm.getByLabel("Referencia del proveedor").fill("AAD-E2E-1");
  await confirm.getByRole("button", { name: "Marcar confirmado por proveedor" }).dblclick();
  await expect(page.getByTestId("booking-status")).toHaveAttribute("data-status", "confirmed");
  await expect(page.getByTestId("charge-notice")).toContainText("Cargo registrado en el folio");
  await expect(page.getByTestId("charge-state")).toHaveAttribute("data-state", "posted");
  expect(await experienceCharges()).toBe(1);
  await page.screenshot({
    path: "docs/design/redesign-2026-11-15/implementation/RD07/posted-1366.png",
    fullPage: true,
  });

  await page.getByRole("link", { name: "Ver folio" }).click();
  await expect(page.locator('[data-testid="ledger-entry"][data-kind="charge"]')).toHaveCount(1);
  await expect(page.locator('[data-testid="folio-balance"][data-currency="USD"]')).toHaveAttribute(
    "data-minor",
    "13000",
  );

  await page.goto(`/experiencias/itinerario/${reservationId}`);
  await expect(page.getByTestId("itinerary-item")).toHaveAttribute("data-status", "confirmed");
  await expect(page.getByTestId("itinerary-item")).toContainText("Ref. AAD-E2E-1");
  await expect(page.getByRole("button", { name: "Imprimir itinerario" })).toBeVisible();
  await page.emulateMedia({ media: "print" });
  await expect(page.getByRole("button", { name: "Imprimir itinerario" })).toBeHidden();
  await page.emulateMedia({ media: "screen" });
});

test("a supplier decline closes a request without any charge", async ({ page }) => {
  const reception = await signedIn(USERS.reception);
  const service = createExperienceService(reception.client, reception.actor, {
    finance: createFinanceService(reception.client, reception.actor),
    reservations: reception.service,
  });
  const requested = await service.request({
    idempotencyKey: newKey("e2e-sierra-clara"),
    reservationId,
    itemId: SIERRA_CLARA,
    serviceDate: arrival,
    startTime: "15:00",
    pax: 2,
    flightNumber: "XX123",
  });
  if (requested.status !== "ok") throw new Error(JSON.stringify(requested));

  await signIn(page);
  await page.goto(`/experiencias/${requested.data.bookingId}`);
  const decline = page.getByTestId("decline-form");
  await decline
    .getByLabel("Motivo: Marcar rechazado por proveedor")
    .fill("Sin vehículos disponibles (ficticio)");
  await decline.getByRole("button", { name: "Marcar rechazado por proveedor" }).click();
  await expect(page.getByTestId("exp-result")).toContainText("rechazada por el proveedor");
  await expect(page.getByTestId("booking-status")).toHaveAttribute("data-status", "declined");
  await expect(page.getByTestId("charge-state")).toHaveAttribute("data-state", "not_due");
  await expect(page.getByTestId("booking-events")).toContainText(
    "Motivo: Sin vehículos disponibles (ficticio)",
  );
  await expect(page.getByTestId("confirm-form")).toHaveCount(0);
  await page.screenshot({
    path: "docs/design/redesign-2026-11-15/implementation/RD07/declined-1366.png",
    fullPage: true,
  });
  expect(await experienceCharges()).toBe(1);
});

test("cancelling keeps the charge; reception cannot reverse it", async ({ page }) => {
  await signIn(page);
  await page.goto(bookingUrl);
  const cancel = page.getByTestId("cancel-form");
  await expect(cancel).toContainText("Cancelar no reembolsa");
  await cancel.getByLabel("Motivo: Cancelar experiencia").fill("Lluvia fuerte (ficticio)");
  await cancel.getByRole("button", { name: "Cancelar experiencia" }).click();
  await expect(page.getByTestId("exp-result")).toContainText("La cancelación no reembolsa");
  await expect(page.getByTestId("booking-status")).toHaveAttribute("data-status", "cancelled");
  await expect(page.getByTestId("charge-state")).toHaveAttribute("data-state", "posted");
  await expect(page.getByTestId("reversal-not-permitted")).toBeVisible();
  await page.screenshot({
    path: "docs/design/redesign-2026-11-15/implementation/RD07/cancelled-posted-1366.png",
    fullPage: true,
  });
  await expect(page.getByTestId("reverse-charge-form")).toHaveCount(0);
  expect(await experienceCharges()).toBe(1);
  const { rows } = await db.query(
    `select count(*)::int as n from public.financial_entries e join public.folios f on f.id = e.folio_id
     where f.reservation_id = $1 and e.kind in ('reversal', 'refund')`,
    [reservationId],
  );
  expect(rows[0].n).toBe(0);
  // Cancelled experiences leave the guest itinerary.
  await page.goto(`/experiencias/itinerario/${reservationId}`);
  await expect(page.getByTestId("itinerary-item")).toHaveCount(0);
});

test("the owner reverses the cancelled charge explicitly", async ({ page }) => {
  await signIn(page, USERS.owner);
  await page.goto(bookingUrl);
  const reverse = page.getByTestId("reverse-charge-form");
  await reverse.getByLabel("Motivo de la reversión").fill("Cancelación por clima aceptada");
  await reverse.getByRole("button", { name: "Revertir cargo en folio" }).click();
  await expect(page.getByTestId("exp-result")).toHaveText("Cargo revertido en el folio.");
  await expect(page.getByTestId("charge-state")).toHaveAttribute("data-state", "reversed");
  await page.screenshot({
    path: "docs/design/redesign-2026-11-15/implementation/RD07/reversed-1366.png",
    fullPage: true,
  });
  await expect(page.getByTestId("booking-events")).toContainText("Cargo revertido");
  await page.goto(`/folios/reserva/${reservationId}`);
  await expect(page.locator('[data-testid="folio-balance"][data-currency="USD"]')).toHaveAttribute(
    "data-minor",
    "0",
  );
});

test("staff of another property and non-owners are denied in Spanish", async ({ page }) => {
  await signIn(page, USERS.otherReception);
  await page.goto(bookingUrl);
  await expect(page.locator("main").getByRole("alert")).toContainText(
    "La solicitud de experiencia no existe en este hotel.",
  );
  await page.goto(`/experiencias/itinerario/${reservationId}`);
  await expect(page.locator("main").getByRole("alert")).toContainText("La reserva no existe.");

  await signIn(page);
  await page.goto("/experiencias/catalogo");
  await expect(page.getByTestId("catalog")).toContainText("Traslado aeropuerto Sierra Clara");
  await expect(page.getByText("Solo un propietario/a puede modificar el catálogo.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Agregar proveedor" })).toHaveCount(0);
});
