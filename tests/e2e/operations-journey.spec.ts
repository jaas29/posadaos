// P06 browser journeys on the canonical local schema with fictional data.
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { addDays, localToday } from "../../src/contracts/dates";
import { ensureOperationsSchema } from "../integration/operations-schema";

const PASSWORD = "Demo-Posada-2026";
const today = localToday("America/Costa_Rica");

let db: pg.Pool;
test.beforeAll(async () => {
  db = new pg.Pool({ connectionString: process.env.POSADA_LOCAL_DB_URL, max: 1 });
  await ensureOperationsSchema(db);
  await db.query(
    "truncate public.operations_task_events, public.operations_tasks, public.operations_requests cascade",
  );
});
test.afterAll(async () => db?.end());

async function signIn(page: Page, email = "recepcion@demo-volcan.test") {
  await page.goto("/ingresar");
  await page.getByLabel("Correo electrónico").fill(email);
  await page.getByLabel("Contraseña").fill(PASSWORD);
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page).toHaveURL(/\/hoy/);
}

test.describe.configure({ mode: "serial" });

test("reception creates, assigns, starts and completes a cleaning task with history", async ({
  page,
}) => {
  await signIn(page);
  await page.goto("/operaciones");
  await expect(page.getByRole("heading", { name: "Operaciones" })).toBeVisible();
  await expect(page.getByTestId("room-board").locator('[data-room="101"]')).toHaveAttribute(
    "data-readiness",
    /unknown|dirty|clean|out_of_service/,
  );
  await page.getByRole("link", { name: "Nueva tarea" }).click();
  await page.getByLabel("Tipo").selectOption("cleaning");
  await page.getByLabel("Título").fill("Limpieza de salida 103");
  await page.getByRole("button", { name: "Crear tarea" }).click();
  // Cleaning needs a room: the form keeps the title and explains the error.
  await expect(page.getByTestId("ops-outcome")).toContainText("necesita una habitación");
  await expect(page.getByLabel("Título")).toHaveValue("Limpieza de salida 103");
  await page.getByLabel("Habitación").selectOption({ label: "103 · Estándar 103" });
  await page.getByLabel("Fecha prevista").fill(today);
  await page.getByRole("button", { name: "Crear tarea" }).click();
  await expect(page.getByTestId("task-result")).toHaveText("Tarea creada.");
  await expect(page.getByTestId("task-status")).toHaveText("Pendiente");

  await page.getByLabel("Persona asignada").selectOption({ index: 1 });
  await page.getByRole("button", { name: "Guardar asignación" }).click();
  await expect(page.getByTestId("task-result")).toHaveText("Asignación guardada.");
  await expect(page.getByTestId("task-assignee")).not.toHaveText("Sin asignar");
  await page.getByRole("button", { name: "Iniciar" }).click();
  await expect(page.getByTestId("task-status")).toHaveText("En curso");
  const taskURL = page.url();
  await page.getByRole("link", { name: "103", exact: true }).click();
  await expect(page).toHaveURL(/\/operaciones\/habitaciones\//);
  const roomURL = page.url();
  await page.getByLabel("Pendiente de limpieza", { exact: true }).check();
  await page.getByLabel("Verificación o motivo").fill("Salida ficticia: pendiente de limpiar");
  await page.getByRole("button", { name: "Registrar estado de la habitación" }).click();
  await expect(page.getByTestId("room-readiness")).toHaveText("Pendiente de limpieza");
  await page.goto(taskURL);
  await page.getByRole("button", { name: "Marcar completada" }).click();
  await expect(page.getByTestId("task-status")).toHaveText("Completada");
  await expect(page.getByTestId("readiness-hint")).toContainText("no queda lista automáticamente");
  await expect(page.getByTestId("task-history").locator("li")).toHaveCount(4);
  await expect(page.getByTestId("task-history")).toContainText("En curso → Completada");

  await page.goto(roomURL);
  await expect(page.getByTestId("room-readiness")).toHaveText("Pendiente de limpieza");
  await page.getByLabel("Lista para el próximo huésped (verificada)").check();
  await page.getByLabel("Verificación o motivo").fill("Inspección ficticia completada");
  await page.getByRole("button", { name: "Registrar estado de la habitación" }).click();
  await expect(page.getByTestId("room-readiness")).toHaveText("Lista para el próximo huésped");
  await page.goto(taskURL);
  await page.getByLabel("Motivo: Reabrir").fill("Faltó reponer toallas");
  await page.getByRole("button", { name: "Reabrir" }).click();
  await expect(page.getByTestId("task-status")).toHaveText("Pendiente");
  await expect(page.getByTestId("task-history")).toContainText("motivo: Faltó reponer toallas");
});

test("a room is put out of service, a conflicting stay is listed untouched, then the block is released", async ({
  page,
}) => {
  await signIn(page);
  const arrival = addDays(today, 60);
  // A stay in room 102 that the block would collide with.
  await page.goto("/reservas/nueva");
  const item = page.getByTestId("stay-item-0");
  await item.getByLabel("Llegada").fill(arrival);
  await item.getByLabel("Salida").fill(addDays(arrival, 2));
  await item
    .getByLabel("Tipo de habitación")
    .selectOption({ label: "Habitación Estándar (máx. 2)" });
  await item
    .getByLabel("Habitación", { exact: true })
    .selectOption({ label: "102 · Estándar 102" });
  await page.getByLabel("Nombre completo").fill("Huésped Ficticio Conflicto P06");
  await page.getByRole("button", { name: "Crear reserva" }).click();
  await expect(page.getByText(/Reserva R-\d{6} creada\./)).toBeVisible();
  const code = (await page.getByTestId("reservation-code").textContent())!.replace("Reserva ", "");
  const revision = await page.getByTestId("reservation-revision").textContent();

  await page.goto("/operaciones/bloqueos");
  await page.getByLabel("Habitación").selectOption({ label: "102 · Estándar 102" });
  await page.getByLabel("Desde (primera noche)").fill(addDays(arrival, 1));
  await page.getByLabel(/Hasta/).fill(addDays(arrival, 3));
  await page
    .getByTestId("block-form")
    .getByLabel("Motivo", { exact: true })
    .fill("Cambio de tuberías (ficticio)");
  await page.getByRole("button", { name: "Poner fuera de servicio" }).click();
  await expect(page.getByTestId("ops-outcome")).toHaveAttribute("data-code", "room_unavailable");
  await expect(page.getByTestId("block-conflicts")).toContainText(code);
  await expect(page.getByTestId("block-form").getByLabel("Motivo", { exact: true })).toHaveValue(
    "Cambio de tuberías (ficticio)",
  );

  // Shift the block after the stay's departure: half-open nights do not conflict.
  await page.getByLabel("Desde (primera noche)").fill(addDays(arrival, 2));
  await page.getByLabel(/Hasta/).fill(addDays(arrival, 4));
  await page.getByRole("button", { name: "Poner fuera de servicio" }).click();
  await expect(page.getByTestId("block-result")).toContainText("fuera de servicio");
  const row = page.getByTestId("active-blocks").locator('li[data-room="102"]');
  await expect(row).toContainText("Cambio de tuberías");

  await page.goto(`/calendario?desde=${addDays(arrival, 2)}&dias=7`);
  await expect(page.getByTestId(`availability-STD-${addDays(arrival, 2)}`)).toHaveText("2");

  await page.goto("/operaciones/bloqueos");
  await row.getByLabel(/Motivo: Liberar 102/).fill("Obra terminada");
  await row.getByRole("button", { name: /Liberar 102/ }).click();
  await expect(page.getByTestId("block-result")).toContainText("liberado");
  await expect(page.getByTestId("active-blocks")).toHaveCount(0);

  await page.goto("/reservas");
  await page.getByLabel("Código, nombre, correo o teléfono").fill(code);
  await page.getByRole("button", { name: "Buscar" }).click();
  await page.getByRole("link", { name: code }).click();
  await expect(page.getByTestId("reservation-revision")).toHaveText(revision!);
  await expect(page.getByTestId("reservation-status")).toHaveText("Confirmada");
});
