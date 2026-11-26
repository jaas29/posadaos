import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { addDays, localToday } from "../../src/contracts/dates";

test.setTimeout(180_000);

const evidence = "docs/design/redesign-2026-11-15/implementation/RD04";
async function capture(page: Page, options: { path: string; fullPage: boolean }) {
  await expect(page.getByText("Cargando…", { exact: true })).toHaveCount(0);
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  });
  await page.screenshot(options);
}

async function signIn(page: Page) {
  await page.goto("/ingresar");
  await page.getByLabel("Correo electrónico").fill("recepcion@demo-volcan.test");
  await page.getByLabel("Contraseña").fill("Demo-Posada-2026");
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page).toHaveURL(/\/hoy/);
}

test("operations routes retain keyboard actions, honest preparation and narrow reflow", async ({
  page,
}) => {
  const db = new pg.Pool({ connectionString: process.env.POSADA_LOCAL_DB_URL, max: 1 });
  const room = await db.query("select id from public.rooms where code = '103' order by id limit 1");
  const task = await db.query(
    "select id from public.operations_tasks order by created_at desc limit 1",
  );
  await db.end();
  expect(room.rowCount).toBe(1);
  expect(task.rowCount).toBe(1);
  await signIn(page);
  const routes: [string, string][] = [
    ["board", "/operaciones"],
    ["maintenance", "/operaciones?tipo=maintenance"],
    ["new-task", "/operaciones/tareas/nueva"],
    ["task", `/operaciones/tareas/${task.rows[0].id}`],
    ["room", `/operaciones/habitaciones/${room.rows[0].id}`],
    ["blocks", "/operaciones/bloqueos"],
  ];
  for (const [label, route] of routes) {
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.goto(route);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations, `${label} axe`).toEqual([]);
    await capture(page, { path: `${evidence}/${label}-1366.png`, fullPage: true });
    for (const width of [1440, 1024, 390, 320]) {
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 844 });
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
        `${label} ${width}px reflow`,
      ).toBe(true);
      if (width === 390 || width === 1440)
        await capture(page, { path: `${evidence}/${label}-${width}.png`, fullPage: true });
    }
  }
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/operaciones");
  await page.getByRole("link", { name: "Mantenimiento", exact: true }).click();
  await expect(page).toHaveURL(/tipo=maintenance/);
  await expect(page.getByRole("link", { name: "Mantenimiento", exact: true })).toHaveAttribute(
    "aria-current",
    "location",
  );
  await page.getByRole("link", { name: "Limpieza", exact: true }).last().focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/tipo=cleaning/);
});

test("untrusted task prefills write nothing and rejected input retains fields with focused recovery", async ({
  page,
}) => {
  await signIn(page);
  const db = new pg.Pool({ connectionString: process.env.POSADA_LOCAL_DB_URL, max: 1 });
  const before = await db.query("select count(*) from public.operations_tasks");
  await page.goto(
    "/operaciones/tareas/nueva?titulo=Revisar%20toallas%20ficticias&habitacion=invalid&tipo=cleaning&fecha=no-fecha",
  );
  await expect(page.getByLabel("Habitación")).toHaveValue("");
  await expect(page.getByLabel("Título")).toHaveValue("Revisar toallas ficticias");
  await expect(page.getByLabel("Fecha prevista")).toHaveValue("");
  const after = await db.query("select count(*) from public.operations_tasks");
  await db.end();
  expect(after.rows[0].count).toBe(before.rows[0].count);
  await page.getByRole("button", { name: "Crear tarea" }).click();
  await expect(page.getByTestId("ops-outcome")).toBeFocused();
  await expect(page.getByLabel("Título")).toHaveValue("Revisar toallas ficticias");
  await page.getByRole("link", { name: "Revisar el campo indicado" }).click();
  await expect(page.getByLabel("Habitación")).toBeFocused();
});

test("failed reads stay unknown and revoked operations access remains denied", async ({ page }) => {
  await signIn(page);
  const db = new pg.Pool({ connectionString: process.env.POSADA_LOCAL_DB_URL, max: 1 });
  try {
    try {
      await db.query(
        "revoke execute on function public.read_room_readiness(uuid,date) from authenticated",
      );
      await db.query("revoke select on public.operations_tasks from authenticated");
      await page.goto("/operaciones?tipo=maintenance");
      await expect(
        page.getByText("No se pudo leer el estado de las habitaciones", { exact: true }),
      ).toBeVisible();
      await expect(
        page.getByTestId("room-board").locator('[data-readiness="unknown"]'),
      ).toHaveCount(6);
      await expect(page.getByTestId("room-board")).toContainText("Tareas abiertas: sin verificar");
      await expect(page.getByTestId("task-list")).toContainText("Total sin verificar");
      await expect(page.getByTestId("task-list")).not.toContainText("No hay tareas abiertas");
      await capture(page, { path: `${evidence}/failed-reads-1366.png`, fullPage: true });
    } finally {
      await db.query(
        "grant execute on function public.read_room_readiness(uuid,date) to authenticated",
      );
      await db.query("grant select on public.operations_tasks to authenticated");
    }
    try {
      await db.query(
        "revoke execute on function public.read_inventory_source(uuid) from authenticated",
      );
      await page.reload();
      await expect(page.getByTestId("room-board")).toContainText("Ocupación no disponible");
      await expect(page.getByTestId("room-board")).toContainText("Ocupación sin verificar");
      await capture(page, { path: `${evidence}/source-failure-1366.png`, fullPage: true });
    } finally {
      await db.query(
        "grant execute on function public.read_inventory_source(uuid) to authenticated",
      );
    }
    try {
      await db.query(
        "delete from public.role_permissions where role='reception' and permission='operations.manage'",
      );
      await page.reload();
      await expect(
        page.getByText("Su rol no tiene acceso a operaciones en este hotel.", { exact: true }),
      ).toBeVisible();
      await expect(page.getByRole("link", { name: "Nueva tarea", exact: true })).toHaveCount(0);
      await page.goto("/operaciones/tareas/nueva");
      await expect(page.getByRole("button", { name: "Crear tarea" })).toHaveCount(0);
    } finally {
      await db.query(
        "insert into public.role_permissions(role,permission) values('reception','operations.manage') on conflict do nothing",
      );
    }
  } finally {
    await db.end();
  }
});

test("inventory landmark retains local, unknown and Cloudbeds source outcomes", async ({
  page,
}) => {
  const db = new pg.Pool({ connectionString: process.env.POSADA_LOCAL_DB_URL, max: 1 });
  const propertyId = "10000000-0000-4000-8000-000000000001";
  const saved = await db.query(
    "select mode, revision from public.inventory_sources where property_id=$1",
    [propertyId],
  );
  const syncHistory = await db.query(
    "select to_jsonb(run) as record from public.cloudbeds_sync_runs run where property_id=$1",
    [propertyId],
  );
  try {
    await db.query("delete from public.cloudbeds_sync_runs where property_id=$1", [propertyId]);
    await db.query(
      "insert into public.inventory_sources(property_id,mode,revision) values($1,'cloudbeds',1) on conflict(property_id) do update set mode='cloudbeds'",
      [propertyId],
    );
    await db.query(
      `insert into public.cloudbeds_reservations(property_id,cloudbeds_id,guest_name,status,arrival,departure,room_name,date_modified)
      values($1,'RD04-SOURCE-FIXTURE','María Fernanda Rodríguez Villalobos de la Cruz Hernández (ficticia)','confirmed',current_date,current_date+2,'103',now())`,
      [propertyId],
    );
    await signIn(page);
    await page.goto("/cloudbeds/RD04-SOURCE-FIXTURE");
    await expect(page.getByRole("heading", { level: 1 })).toContainText("María Fernanda");
    const source = page.getByRole("complementary", { name: "Contexto de inventario" });
    await expect(source).toContainText("Inventario de Cloudbeds · Copia API");
    await expect(source).toContainText("Cobertura no verificada");
    await expect(source).toContainText("Fecha desconocida");
    await expect(page.getByText("Solo lectura", { exact: true })).toBeVisible();
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
    await page.setViewportSize({ width: 320, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(
      true,
    );
    await page.getByRole("link", { name: "← Volver a Hoy" }).focus();
    await expect(page.getByRole("link", { name: "← Volver a Hoy" })).toBeFocused();
    await capture(page, { path: `${evidence}/cloudbeds-source-320.png`, fullPage: true });
    await page.goto("/operaciones");
    await expect(page.getByTestId("room-board")).toContainText("Ocupación sin verificar");
    await capture(page, { path: `${evidence}/cloudbeds-operations-320.png`, fullPage: true });
  } finally {
    await db.query(
      "insert into public.cloudbeds_sync_runs select * from jsonb_populate_recordset(null::public.cloudbeds_sync_runs, $1::jsonb)",
      [JSON.stringify(syncHistory.rows.map((row) => row.record))],
    );
    await db.query(
      "delete from public.cloudbeds_reservations where property_id=$1 and cloudbeds_id='RD04-SOURCE-FIXTURE'",
      [propertyId],
    );
    if (saved.rowCount)
      await db.query(
        "update public.inventory_sources set mode=$2,revision=$3 where property_id=$1",
        [propertyId, saved.rows[0].mode, saved.rows[0].revision],
      );
    else await db.query("delete from public.inventory_sources where property_id=$1", [propertyId]);
    await db.end();
  }
});

test("an occupied room keeps preparation distinct and long maintenance tasks stay usable", async ({
  page,
}) => {
  await signIn(page);
  const today = localToday("America/Costa_Rica");
  const fixtureDb = new pg.Pool({ connectionString: process.env.POSADA_LOCAL_DB_URL, max: 1 });
  try {
    const availability = await fixtureDb.query(
      "select count(*)::int as count from public.room_assignments where property_id=$1 and room_id=$2 and released_at is null and nights && daterange($3::date, $3::date+1, '[)')",
      ["10000000-0000-4000-8000-000000000001", "30000000-0000-4000-8000-000000000005", today],
    );
    expect(availability.rows[0].count).toBe(0);
  } finally {
    await fixtureDb.end();
  }
  await page.goto("/reservas/nueva");
  const item = page.getByTestId("stay-item-0");
  await item.getByLabel("Llegada").fill(today);
  await item.getByLabel("Salida").fill(addDays(today, 1));
  await item.getByLabel("Tipo de habitación").selectOption({ label: "Cabina Familiar (máx. 4)" });
  await item.getByLabel("Habitación", { exact: true }).selectOption({ label: "C2 · Cabina 2" });
  const guest = "María Fernanda Rodríguez Villalobos de la Cruz Hernández (ficticia)";
  await page.getByLabel("Nombre completo").fill(guest);
  await page.getByRole("button", { name: "Crear reserva" }).click();
  await expect(page.getByTestId("reservation-code")).toBeVisible();
  await page.getByRole("link", { name: "Registrar entrada", exact: true }).click();
  await page.getByLabel(/Registrar la entrada en C2/).check();
  await page
    .getByLabel("Motivo de la decisión")
    .fill("Inspección explícita ficticia; preparación aún sin registrar");
  await page.getByRole("button", { name: "Registrar entrada", exact: true }).click();
  await expect(page.getByTestId("stay-status")).toHaveText("En casa");
  await page.goto("/operaciones");
  const room = page.getByTestId("room-board").locator('[data-room="C2"]');
  await expect(room).toHaveAttribute("data-readiness", "unknown");
  await expect(room).toContainText("En casa");
  await expect(room).toContainText(guest);
  await page.setViewportSize({ width: 320, height: 844 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await capture(page, { path: `${evidence}/occupied-unknown-320.png`, fullPage: true });
  await room.getByRole("link", { name: "Ver preparación →" }).click();
  await expect(page.getByTestId("room-readiness")).toHaveText("Sin confirmación");
  await expect(page.getByRole("main")).toContainText("En casa");
  await page.goto("/operaciones/tareas/nueva?tipo=maintenance");
  const title =
    "Revisión ficticia de ventilación y reposición de elementos en áreas comunes para la recepción de huéspedes con nombres y solicitudes extensas";
  await page.getByLabel("Título").fill(title);
  await page.getByRole("button", { name: "Crear tarea" }).click();
  await expect(page.getByTestId("task-status")).toHaveText("Pendiente");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page
    .getByLabel("Motivo: Cancelar tarea")
    .fill("Duplicado detectado por recepción ficticia");
  await page.getByRole("button", { name: "Cancelar tarea", exact: true }).click();
  await expect(page.getByTestId("task-status")).toHaveText("Cancelada");
  await expect(page.getByTestId("task-history")).toContainText("Duplicado detectado");
  await capture(page, { path: `${evidence}/cancelled-long-title-320.png`, fullPage: true });
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});
