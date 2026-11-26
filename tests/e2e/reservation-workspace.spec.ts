// P03 workspace journeys against the real local module (slot database). Operations the
// module does not offer yet must show an honest unavailable state; journeys that need
// the P02 capabilities skip with an explicit reason until they are integrated.
import { expect, test, type Page } from "@playwright/test";
import { addDays, localToday } from "../../src/contracts/dates";

const PASSWORD = "Demo-Posada-2026";
const arrival = addDays(localToday("America/Costa_Rica"), 45);
const departure = addDays(arrival, 4);
const GUEST = "Grupo Taller Ficticio";

const appAlert = (page: Page) => page.locator('[role="alert"]:not(#__next-route-announcer__)');

async function signIn(page: Page) {
  await page.goto("/ingresar");
  await page.getByLabel("Correo electrónico").fill("recepcion@demo-volcan.test");
  await page.getByLabel("Contraseña").fill(PASSWORD);
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page).toHaveURL(/\/hoy/);
}

async function openReservation(page: Page, code: string) {
  await page.goto(`/calendario?desde=${arrival}`);
  await page
    .getByRole("link", { name: `Abrir reserva ${code}` })
    .first()
    .click();
  await expect(page.getByTestId("reservation-code")).toHaveText(`Reserva ${code}`);
}

const capabilityMissing = async (page: Page, name: string) => {
  const notice = page.getByTestId("capability-unavailable");
  if ((await notice.count()) === 0) return false;
  return ((await notice.first().getAttribute("data-missing")) ?? "").split(",").includes(name);
};

let code = "";

test.describe.configure({ mode: "serial" });

test("reception creates a two-room reservation with one assigned and one unassigned room", async ({
  page,
}) => {
  await signIn(page);
  await page.getByRole("link", { name: "Nueva reserva" }).first().click();
  const first = page.getByTestId("stay-item-0");
  await first.getByLabel("Llegada").fill(arrival);
  await first.getByLabel("Salida").fill(departure);
  await first
    .getByLabel("Tipo de habitación")
    .selectOption({ label: "Habitación Estándar (máx. 2)" });
  await first
    .getByLabel("Habitación", { exact: true })
    .selectOption({ label: "101 · Estándar 101" });

  await page.getByRole("button", { name: "Agregar otra habitación" }).click();
  const second = page.getByTestId("stay-item-1");
  await expect(second.getByLabel("Llegada")).toHaveValue(arrival);
  await second.getByLabel("Tipo de habitación").selectOption({ label: "Cabina Familiar (máx. 4)" });
  await second.getByLabel("Adultos").fill("3");
  await second.getByLabel("Niños").fill("1");
  await expect(page.getByRole("heading", { name: /2 habitaciones/ })).toBeVisible();

  await page.getByLabel("Nombre completo").fill(GUEST);
  await page.getByRole("button", { name: "Crear reserva" }).click();
  await expect(page.getByText(/Reserva R-\d{6} creada\./)).toBeVisible();
  code = (await page.getByTestId("reservation-code").textContent())!.replace("Reserva ", "");

  const rows = page.getByTestId("stay-item-row");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText("Habitación Estándar");
  await expect(rows.nth(0).getByTestId("assignment-segment")).toHaveAttribute("data-room", "101");
  await expect(rows.nth(1)).toContainText("Cabina Familiar");
  await expect(rows.nth(1)).toContainText("3 adulto(s), 1 niño(s)");
  await expect(rows.nth(1)).toContainText("Sin asignar");
  await expect(rows.nth(0).getByRole("link", { name: /Mover habitación 1/ })).toBeVisible();
  await expect(rows.nth(1).getByRole("link", { name: /Asignar habitación 2/ })).toBeVisible();
  await expect(page.getByRole("link", { name: "Modificar reserva" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Cancelar reserva" })).toBeVisible();
  await expect(page.getByText("no se muestran montos")).toBeVisible();
});

test("a conflicting multi-room booking keeps every room the user entered", async ({ page }) => {
  await signIn(page);
  await page.goto("/reservas/nueva");
  const first = page.getByTestId("stay-item-0");
  await first.getByLabel("Llegada").fill(arrival);
  await first.getByLabel("Salida").fill(departure);
  await first
    .getByLabel("Tipo de habitación")
    .selectOption({ label: "Habitación Estándar (máx. 2)" });
  await first
    .getByLabel("Habitación", { exact: true })
    .selectOption({ label: "101 · Estándar 101" });
  await page.getByRole("button", { name: "Agregar otra habitación" }).click();
  await page.getByTestId("stay-item-1").getByLabel("Adultos").fill("1");
  await page.getByLabel("Nombre completo").fill("Huésped Conflicto Multi");
  await page.getByRole("button", { name: "Crear reserva" }).click();

  await expect(appAlert(page)).toContainText("Sin disponibilidad");
  await expect(appAlert(page)).toContainText("ya está ocupada");
  await expect(page.getByTestId("stay-item-1")).toBeVisible();
  await expect(page.getByTestId("stay-item-1").getByLabel("Adultos")).toHaveValue("1");
  await expect(first.getByLabel("Habitación", { exact: true })).toHaveValue(/.+/);
  await expect(page.getByLabel("Nombre completo")).toHaveValue("Huésped Conflicto Multi");
});

test("calendar shows the selected range, assigned and unassigned rooms with visible controls", async ({
  page,
}) => {
  await signIn(page);
  await page.goto(`/calendario?desde=${arrival}`);
  await expect(page.getByTestId("calendar-range")).toContainText("14 noches");
  await expect(page.getByTestId("room-row-101")).toContainText(code);
  await expect(page.getByTestId("unassigned-FAM")).toContainText(code);
  const bar = page.locator(`[data-testid="calendar-entry"][data-code="${code}"]`).first();
  await expect(bar).toHaveAttribute("aria-label", /Confirmada|Pendiente/);

  const unassignedRow = page.locator(
    `[data-testid="stay-row"][data-code="${code}"][data-assigned="no"]`,
  );
  await expect(unassignedRow).toContainText("Cabina Familiar");
  await expect(
    unassignedRow.getByRole("link", { name: `Asignar habitación de ${code}` }),
  ).toBeVisible();
  const assignedRow = page.locator(
    `[data-testid="stay-row"][data-code="${code}"][data-assigned="si"]`,
  );
  await expect(assignedRow).toContainText("101");
  await expect(
    assignedRow.getByRole("link", { name: `Mover habitación de ${code}` }),
  ).toBeVisible();

  await page.getByText("Filtros", { exact: true }).click();
  await page.getByLabel("Solo sin asignar").check();
  await page.getByLabel("Noches visibles").selectOption("31");
  await page.getByRole("button", { name: "Aplicar" }).click();
  await expect(page).toHaveURL(/dias=31/);
  await expect(page.getByTestId("calendar-range")).toContainText("31 noches");
  await expect(page.getByTestId("room-row-101")).not.toContainText(code);
  await expect(page.getByTestId("unassigned-FAM")).toContainText(code);

  await page.getByRole("link", { name: /31 días después/ }).click();
  await expect(page).toHaveURL(new RegExp(`desde=${addDays(arrival, 31)}`));
  await expect(page.getByTestId("unassigned-FAM")).not.toContainText(code);
});

test("reservation search or range listing finds the booking", async ({ page }) => {
  await signIn(page);
  await page.goto("/reservas");
  if (await capabilityMissing(page, "searchReservations")) {
    // P01 module: honest notice plus an active-booking listing from the calendar interface.
    await expect(page.getByTestId("capability-unavailable")).toContainText("Buscar reservas");
    await page.getByLabel("Estadías desde").fill(arrival);
    await page.getByRole("button", { name: "Filtrar" }).click();
    await expect(page.getByTestId("listing-mode")).toBeVisible();
  } else {
    await page.getByLabel("Código, nombre, correo o teléfono").fill(code);
    await page.getByRole("button", { name: "Buscar" }).click();
  }
  const row = page.locator(`[data-testid="reservation-results"] tr[data-code="${code}"]`);
  await expect(row).toContainText(GUEST);
  await expect(row).toContainText("101");
  await expect(row).toContainText("Sin asignar");
  await row.getByRole("link", { name: code }).click();
  await expect(page.getByTestId("reservation-code")).toHaveText(`Reserva ${code}`);
});

test.describe("real workspace operations (require P02 integration)", () => {
  test.beforeEach(async ({ page }) => {
    await signIn(page);
    await openReservation(page, code);
    test.skip(
      await capabilityMissing(page, "assignReservation"),
      "Waits for the P02 reservation implementation; not exercised against P01.",
    );
  });

  test("room move keeps both segments; an occupied room is rejected with input preserved", async ({
    page,
  }) => {
    await page.getByRole("link", { name: /Mover habitación 1/ }).click();
    await page.getByRole("button", { name: "Agregar cambio de habitación" }).click();
    await page.getByLabel("Habitación (tramo 2)").selectOption({ label: "102 · Estándar 102" });
    await page.getByLabel("Motivo de la asignación o el cambio").fill("Mantenimiento en 101");
    await page.getByRole("button", { name: "Guardar asignación" }).click();
    await expect(page.getByTestId("mutation-result")).toContainText("Asignación");
    const segments = page.getByTestId("stay-item-row").nth(0).getByTestId("assignment-segment");
    await expect(segments).toHaveCount(2);
    await expect(segments.nth(0)).toHaveAttribute("data-room", "101");
    await expect(segments.nth(1)).toHaveAttribute("data-room", "102");

    await page.goto(`/calendario?desde=${arrival}`);
    await expect(
      page.getByTestId("room-row-102").locator(`[data-code="${code}"][data-segment="last"]`),
    ).toBeVisible();

    // Occupy C1 with another booking, then try to assign the family room to it.
    await page.goto("/reservas/nueva");
    const item = page.getByTestId("stay-item-0");
    await item.getByLabel("Llegada").fill(arrival);
    await item.getByLabel("Salida").fill(departure);
    await item.getByLabel("Tipo de habitación").selectOption({ label: "Cabina Familiar (máx. 4)" });
    await item.getByLabel("Habitación", { exact: true }).selectOption({ label: "C1 · Cabina 1" });
    await page.getByLabel("Nombre completo").fill("Ocupante Ficticio C1");
    await page.getByRole("button", { name: "Crear reserva" }).click();
    await expect(page.getByText(/Reserva R-\d{6} creada\./)).toBeVisible();

    await openReservation(page, code);
    await page.getByRole("link", { name: /Asignar habitación 2/ }).click();
    await page.getByLabel("Habitación (tramo 1)").selectOption({
      label: "C1 · Cabina 1 — ocupada en parte del tramo",
    });
    await expect(page.getByText(/Ocupada por R-\d{6}/)).toBeVisible();
    await page.getByLabel("Motivo de la asignación o el cambio").fill("Preferencia del grupo");
    await page.getByRole("button", { name: "Guardar asignación" }).click();
    await expect(page.getByTestId("form-outcome")).toHaveAttribute("data-tone", "conflict");
    await expect(page.getByLabel("Habitación (tramo 1)")).toHaveValue(/.+/);
    await expect(page.getByLabel("Motivo de la asignación o el cambio")).toHaveValue(
      "Preferencia del grupo",
    );
  });

  test("a stale revision keeps the edit and offers the current revision", async ({
    page,
    context,
  }) => {
    await page.getByRole("link", { name: "Modificar reserva" }).click();
    await page.getByLabel("Notas").fill("Edición en la primera pestaña");
    const other = await context.newPage();
    await other.goto(page.url());
    await other.getByLabel("Notas").fill("Edición concurrente");
    await other.getByLabel("Motivo del cambio").fill("Cambio concurrente");
    await other.getByRole("button", { name: "Guardar cambios" }).click();
    await expect(other.getByTestId("mutation-result")).toBeVisible();

    await page.getByLabel("Motivo del cambio").fill("Cambio desactualizado");
    await page.getByRole("button", { name: "Guardar cambios" }).click();
    await expect(page.getByTestId("form-outcome")).toHaveAttribute("data-tone", "stale");
    await expect(page.getByLabel("Notas")).toHaveValue("Edición en la primera pestaña");
    await page.getByRole("button", { name: /Aplicar mis datos sobre la revisión/ }).click();
    await page.getByRole("button", { name: "Guardar cambios" }).click();
    await expect(page.getByTestId("mutation-result")).toContainText("modificada");
    const keptSegments = page.getByTestId("stay-item-row").nth(0).getByTestId("assignment-segment");
    await expect(keptSegments).toHaveCount(2);
    await expect(keptSegments.nth(0)).toHaveAttribute("data-room", "101");
    await expect(keptSegments.nth(1)).toHaveAttribute("data-room", "102");
  });

  test("cancellation needs a reason and confirmation and never refunds", async ({ page }) => {
    await page.getByRole("link", { name: "Cancelar reserva" }).click();
    await page.getByLabel("Motivo de la cancelación").fill("El huésped canceló por teléfono");
    await page.getByLabel(/Confirmo que deseo cancelar/).check();
    await page.getByRole("button", { name: "Cancelar reserva" }).click();
    await expect(page.getByTestId("mutation-result")).toContainText(
      "No se emitió ningún reembolso",
    );
    await expect(page.getByTestId("reservation-status")).toHaveText("Cancelada");
  });
});
