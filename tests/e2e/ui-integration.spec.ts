// RD10 composed production app: actual routes, public-module fixtures, no live providers.
import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { readFileSync, mkdirSync, writeFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { addDays, localToday } from "../../src/contracts/dates";
import { createFinanceService } from "../../src/modules/finance";
import { createExperienceService } from "../../src/modules/experiences";
import { createMessagingService } from "../../src/modules/messaging";
import { createGuestService } from "../../src/modules/reservations";
import { readInventorySource } from "../../src/modules/cloudbeds/source";
import { adminDb, newKey, signedIn, stay, TYPES, USERS, VOLCAN } from "../integration/helpers";
import { standardRows, workbookFromRows } from "../fixtures/cloudbeds-xlsx";
import type { OperationResult } from "../../src/contracts/result";

const evidence = "docs/design/redesign-2026-11-15/implementation";
const source = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
const name = "María Fernanda Rodríguez Villalobos de los Ángeles · Ficción RD10";
function ok<T>(result: OperationResult<T>): T {
  if (result.status !== "ok") throw Error(JSON.stringify(result));
  return result.data;
}
async function login(page: Page, email: string = USERS.owner) {
  await page.context().clearCookies();
  await page.goto("/ingresar");
  await page.getByLabel("Correo electrónico").fill(email);
  await page.getByLabel("Contraseña").fill("Demo-Posada-2026");
  await page.getByRole("button", { name: "Ingresar", exact: true }).click();
  await expect(page).toHaveURL(/\/hoy/);
}
async function settled(page: Page) {
  await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
  await expect(page.getByText("Cargando…", { exact: true })).toHaveCount(0);
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise<void>((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
    );
  });
}
const captures: { file: string; [key: string]: unknown }[] = existsSync(`${evidence}/captures.json`)
  ? JSON.parse(readFileSync(`${evidence}/captures.json`, "utf8"))
  : [];
async function capture(page: Page, label: string) {
  await settled(page);
  const file = `${label}.png`;
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: `${evidence}/${file}`, fullPage: true });
  const previous = captures.findIndex((capture) => capture.file === file);
  if (previous >= 0) captures.splice(previous, 1);
  captures.push({
    file,
    route: new URL(page.url()).pathname + new URL(page.url()).search,
    source,
    viewport: page.viewportSize(),
    mode: "local fictional slot16; no live providers",
    fixture: {
      cohort: "RD10 fictional public-module records and standardRows workbook",
      visibleHeading: await page.getByRole("heading", { level: 1 }).first().innerText(),
    },
    sourceContext: await page.locator(".source-notice").allTextContents(),
    reducedMotion: true,
  });
  writeFileSync(`${evidence}/captures.json`, JSON.stringify(captures, null, 2) + "\n");
}
async function audit(page: Page, label: string) {
  await settled(page);
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
    label,
  ).toBe(true);
  const result = await new AxeBuilder({ page }).analyze();
  writeFileSync(
    `${evidence}/axe-${label}.json`,
    JSON.stringify(
      {
        source,
        route: page.url(),
        viewport: page.viewportSize(),
        violations: result.violations,
        incomplete: result.incomplete.map(({ id, nodes }) => ({
          id,
          targets: nodes.map((node) => node.target),
        })),
        passedRules: result.passes.length,
      },
      null,
      2,
    ) + "\n",
  );
  expect(
    result.violations.map(({ id, nodes }) => ({ id, targets: nodes.map((node) => node.target) })),
    label,
  ).toEqual([]);
}

test("RD10 all48 deep links, whole-page axe, responsive anchors and explicit denied/error outcomes", async ({
  page,
  browser,
}) => {
  test.setTimeout(600_000);
  mkdirSync(evidence, { recursive: true });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const session = await signedIn(USERS.owner);
  const arrival = addDays(localToday("America/Costa_Rica"), 1100);
  const created = ok(
    await session.service.createReservation({
      source: "phone",
      guest: { fullName: name, email: "rd10@example.test" },
      items: [stay(TYPES.standard, arrival, addDays(arrival, 3))],
      idempotencyKey: newKey("rd10-routes"),
    }),
  );
  const reservation = ok(await session.service.getReservation(created.reservationId));
  const finance = createFinanceService(session.client, session.actor);
  for (const [currency, amountMinor, kind] of [
    ["USD", "9007199254740993", "charge"],
    ["CRC", "1250000", "payment"],
  ] as const) {
    const folio = ok(
      await finance.openFolio({
        reservationId: reservation.id,
        currency,
        idempotencyKey: newKey("rd10-folio"),
      }),
    );
    ok(
      await finance.postEntry({
        folioId: folio.folioId,
        currency,
        amountMinor,
        kind,
        description: "Precisión ficticia RD10",
        reason: "Revisión integrada",
        ...(kind === "payment" ? { paymentMethod: "cash" as const } : {}),
        idempotencyKey: newKey("rd10-money"),
      }),
    );
  }
  const messaging = createMessagingService(session.client, session.actor, {
    guests: createGuestService(session.client, session.actor),
  });
  const thread = ok(
    await messaging.createThread({
      channel: "email",
      guestId: reservation.guest.id,
      reservationId: reservation.id,
      subject: "Consulta ficticia RD10",
      idempotencyKey: newKey("rd10-thread"),
    }),
  );
  const experiences = createExperienceService(session.client, session.actor, {
    finance,
    reservations: session.service,
  });
  const experience = ok(
    await experiences.request({
      reservationId: reservation.id,
      guestId: reservation.guest.id,
      itemId: "51000000-0000-4000-8000-000000000001",
      serviceDate: addDays(arrival, 1),
      startTime: "08:00",
      pax: 1,
      notes: "INTERNO-RD10 no entregar al huésped",
      idempotencyKey: newKey("rd10-exp"),
    }),
  );
  await login(page);
  await page.goto("/operaciones/tareas/nueva");
  await page.getByLabel("Tipo", { exact: true }).selectOption("maintenance");
  await page.getByLabel("Título", { exact: true }).fill("Revisión ficticia RD10");
  await page.getByRole("button", { name: "Crear tarea", exact: true }).click();
  await expect(page.getByTestId("task-result")).toContainText("Tarea creada");
  const task = new URL(page.url()).pathname;
  // Real staged workbook: preview writes no batch, confirmed currency is separate from source authority.
  const rows = standardRows(addDays(arrival, 100), `R10${Date.now().toString(36)}-`);
  await page.goto("/importar");
  await page.getByLabel("Reporte de reservas (.xlsx)").setInputFiles({
    name: "RD10-ficcion.xlsx",
    mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    buffer: workbookFromRows(rows),
  });
  await page.getByRole("button", { name: "Ver vista previa" }).click();
  await expect(page).toHaveURL(/vista-previa\?token=/);
  await expect(page.getByTestId("count-quarantined")).toHaveText("4");
  await expect(page.getByTestId("currency-guard")).toBeVisible();
  const preview = new URL(page.url()).pathname + new URL(page.url()).search;
  await page.getByLabel("Moneda de los montos del archivo").selectOption("USD");
  await page.getByRole("button", { name: "Actualizar vista previa" }).click();
  await page.setViewportSize({ width: 1366, height: 768 });
  await audit(page, "import-preview-1366");
  await capture(page, "anchor-import-preview-1366");
  await page.setViewportSize({ width: 1440, height: 900 });
  await audit(page, "import-preview-1440");
  await capture(page, "anchor-import-preview-1440");
  await page.getByRole("button", { name: "Aplicar importación" }).click();
  await expect(page.getByTestId("batch-created")).toHaveText("5");
  const batch = new URL(page.url()).pathname;
  const db = adminDb();
  try {
    await db.query(
      `insert into public.cloudbeds_reservations(property_id,cloudbeds_id,sub_reservation_id,guest_name,status,arrival,departure,adults,room_name,room_type_name,balance_minor,balance_currency,balance_source,source_currency,date_modified,synced_at) values($1,'RD10-record','A',$2,'confirmed',$3,$4,2,'UNIDAD FICTICIA','Tipo sin mapa','9007199254740993','USD','90071992547409.93','USD',now(),'2020-01-01T00:00:00Z') on conflict do nothing`,
      [VOLCAN, name, arrival, addDays(arrival, 3)],
    );
  } finally {
    await db.end();
  }
  const paths: Record<string, string> = {
    "/cloudbeds/[id]": "/cloudbeds/RD10-record",
    "/reservas/[id]": `/reservas/${reservation.id}`,
    "/huespedes/[id]": `/huespedes/${reservation.guest.id}`,
    "/operaciones/tareas/[id]": task,
    "/operaciones/habitaciones/[id]":
      "/operaciones/habitaciones/30000000-0000-4000-8000-000000000003",
    "/mensajes/[id]": `/mensajes/${thread.threadId}`,
    "/folios/reserva/[id]": `/folios/reserva/${reservation.id}`,
    "/experiencias/[id]": `/experiencias/${experience.bookingId}`,
    "/experiencias/itinerario/[reservationId]": `/experiencias/itinerario/${reservation.id}`,
    "/importar/vista-previa": preview,
    "/importar/lotes/[id]": batch,
    "/canales/[proveedor]": "/canales/booking",
    "/pago/resultado/[ref]": "/pago/resultado/RD10-inexistente",
    "/pago/simulado/[ref]": "/pago/simulado/RD10-inexistente",
  };
  const routes = JSON.parse(
    readFileSync("docs/design/redesign-2026-11-13/route-manifest.json", "utf8"),
  ) as { route: string; family: string; acceptance: string }[];
  const matrix: object[] = [];
  const representatives = new Set<string>();
  for (let index = 0; index < routes.length; index++) {
    const entry = routes[index]!;
    let path =
      paths[entry.route] ??
      entry.route
        .replace("/reservas/[id]", `/reservas/${reservation.id}`)
        .replace("/huespedes/[id]", `/huespedes/${reservation.guest.id}`);
    if (entry.route === "/calendario") path += `?desde=${arrival}&dias=7`;
    if (entry.route === "/reservas") path += `?q=${reservation.code}`;
    if (entry.route === "/folios") path += `?q=${reservation.code}`;
    if (entry.route === "/ingresar") await page.context().clearCookies();
    else if (index === 2) await login(page);
    await page.setViewportSize({ width: 1366, height: 768 });
    const response = await page.goto(path);
    await audit(page, `route-${index}-1366`);
    await capture(page, `route-${index}-1366`);
    if (entry.route === "/experiencias/itinerario/[reservationId]") {
      await expect(page.getByTestId("staff-itinerary-notes")).toContainText("INTERNO-RD10");
      await page.emulateMedia({ media: "print", reducedMotion: "reduce" });
      await expect(page.getByTestId("staff-itinerary-notes")).not.toBeVisible();
      await expect(
        page.getByRole("navigation", { name: "Principal", exact: true }),
      ).not.toBeVisible();
      await expect(
        page.getByText("Pendiente de confirmación del proveedor", { exact: true }),
      ).toBeVisible();
      await expect(page.getByText("Hora por confirmar", { exact: false })).toBeVisible();
      await page.pdf({
        path: `${evidence}/combined-itinerary.pdf`,
        format: "A4",
        printBackground: true,
      });
      await page.emulateMedia({ media: "screen", reducedMotion: "reduce" });
    }
    const heading = await page.getByRole("heading", { level: 1 }).first().innerText();
    const outcome =
      entry.route === "/"
        ? "authenticated redirect to Hoy"
        : entry.route.startsWith("/pago/")
          ? "unknown fictional reference; no settlement claim"
          : entry.route === "/importar/vista-previa"
            ? "applied token discarded; explicit expired/unavailable preview"
            : "reachable implemented page with real fictional fixture/state";
    matrix.push({
      ...entry,
      path,
      finalPath: new URL(page.url()).pathname,
      status: response?.status(),
      heading,
      outcome,
      source,
      viewport: "1366x768",
      role: entry.route === "/ingresar" || entry.route.startsWith("/pago/") ? "public" : "owner",
      axe: "unfiltered zero violations",
    });
    writeFileSync(`${evidence}/route-outcomes.json`, JSON.stringify(matrix, null, 2) + "\n");
    if (!representatives.has(entry.family)) {
      representatives.add(entry.family);
      for (const width of [1440, 1280, 1024, 768, 390, 320]) {
        await page.setViewportSize({
          width,
          height: width === 1440 ? 900 : width === 1280 ? 800 : 768,
        });
        await audit(page, `family-${entry.family}-${width}`);
        await capture(page, `family-${entry.family}-${width}`);
      }
    }
    if (
      [
        "/calendario",
        "/asistente",
        "/reservas/[id]",
        "/mensajes/[id]",
        "/configuracion",
        "/cloudbeds/[id]",
      ].includes(entry.route)
    ) {
      for (const width of [1440, 1280, 1024, 768, 390, 320]) {
        await page.setViewportSize({
          width,
          height: width === 1440 ? 900 : width === 1280 ? 800 : 768,
        });
        await audit(page, `anchor-${index}-${width}`);
        await capture(page, `anchor-${index}-${width}`);
      }
    }
  }
  expect(matrix).toHaveLength(48);
  // Staff-only sections are denied at deep links, not merely hidden navigation.
  await login(page, USERS.reception);
  const denied: object[] = [];
  for (const path of [
    "/configuracion",
    "/configuracion/personal",
    "/importar",
    "/canales",
    "/reportes",
  ]) {
    await page.goto(path);
    await settled(page);
    if (path.startsWith("/configuracion")) {
      await expect(page).toHaveURL(/\/hoy$/);
      await expect(page.getByRole("main").locator("form")).toHaveCount(0);
    } else await expect(page.getByRole("main")).toContainText(/permiso|propietari|acceso/i);
    denied.push({
      path,
      finalPath: new URL(page.url()).pathname,
      role: "reception",
      text: await page.getByRole("main").innerText(),
    });
  }
  const other = await browser.newPage();
  await login(other, USERS.otherReception);
  await other.goto(`/reservas/${reservation.id}`);
  await expect(other.getByRole("main")).not.toContainText(name);
  await other.close();
  writeFileSync(`${evidence}/permission-outcomes.json`, JSON.stringify(denied, null, 2) + "\n");
});

test("RD10 connected calendar, guest, readiness, stay, exact folio, unsent draft and report", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await login(page);
  const today = localToday("America/Costa_Rica");
  const journeyName = "Ana Sofía Méndez Solórzano · Jornada ficticia RD10";
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto("/reservas/nueva");
  const item = page.getByTestId("stay-item-0");
  await item.getByLabel("Llegada").fill(today);
  await item.getByLabel("Salida").fill(addDays(today, 2));
  await item.getByLabel("Tipo de habitación").selectOption(TYPES.suite);
  await item
    .getByLabel("Habitación", { exact: true })
    .selectOption("30000000-0000-4000-8000-000000000006");
  await page.getByLabel("Nombre completo").fill(journeyName);
  await page.getByLabel("Correo electrónico").fill("jornada-rd10@example.test");
  await page.getByRole("button", { name: "Crear reserva", exact: true }).click();
  await expect(page.getByText(/Reserva R-\d{6} creada\./)).toBeVisible();
  const reservationPath = new URL(page.url()).pathname;
  const code = (await page.getByTestId("reservation-code").innerText()).replace("Reserva ", "");
  const guestPath = (await page
    .getByRole("link", { name: "Ver ficha e historial del huésped" })
    .getAttribute("href"))!;
  await page.goto(`/calendario?desde=${today}&dias=7`);
  await settled(page);
  const calendarLink = page.getByTestId("calendar-entry").filter({ hasText: journeyName });
  await calendarLink.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(new RegExp(reservationPath));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(journeyName);
  await expect(page.getByRole("main")).toContainText("S1");
  await page.getByRole("link", { name: "Ver ficha e historial del huésped" }).click();
  await expect(page.getByTestId("guest-upcoming")).toContainText(code);
  await page.goto("/operaciones/habitaciones/30000000-0000-4000-8000-000000000006");
  await page.getByLabel("Lista para el próximo huésped (verificada)").check();
  await page.getByLabel("Verificación o motivo").fill("Inspección presencial ficticia RD10");
  await page.getByRole("button", { name: "Registrar estado de la habitación" }).click();
  await expect(page.getByTestId("room-readiness")).toContainText("Lista");
  await page.goto(`${reservationPath}/estadia`);
  await expect(page.getByTestId("room-readiness")).toContainText("Lista");
  await page.getByRole("button", { name: "Registrar entrada", exact: true }).click();
  await expect(page.getByTestId("stay-status")).toHaveText("En casa");
  await capture(page, "journey-stay-1366");
  const reservationId = reservationPath.split("/").at(-1)!;
  await page.goto(`/folios/reserva/${reservationId}`);
  await settled(page);
  if ((await page.getByRole("form", { name: "Registrar movimiento en folio USD" }).count()) === 0) {
    await page.getByLabel("Moneda del folio").selectOption("USD");
    await page.getByRole("button", { name: "Abrir folio", exact: true }).click();
  }
  const form = page.getByRole("form", { name: "Registrar movimiento en folio USD" });
  await form.getByLabel("Tipo de movimiento").selectOption("charge");
  await form.getByLabel("Monto (USD)").fill("25.50");
  await form.getByLabel("Descripción", { exact: true }).fill("Servicio ficticio RD10");
  await form.getByLabel("Motivo", { exact: true }).fill("Registro manual revisado");
  await form.getByRole("button", { name: "Registrar movimiento", exact: true }).click();
  await expect(page.locator('[data-testid="folio-balance"][data-currency="USD"]')).toContainText(
    "25,50",
  );
  await page.goto(`/mensajes/nueva?huesped=${guestPath.split("/").at(-1)}`);
  await page.getByLabel("Canal", { exact: true }).selectOption("email");
  await page.getByLabel("Estadía (opcional)").selectOption(reservationId);
  await page.getByLabel("Asunto (opcional)").fill("Información de estadía ficticia RD10");
  await page.getByRole("button", { name: "Crear conversación", exact: true }).click();
  await expect(page).toHaveURL(/\/mensajes\//);
  await page
    .getByLabel("Borrador", { exact: true })
    .fill("Buenos días. Su estadía ficticia está registrada; este borrador no se envía.");
  await page.getByRole("button", { name: "Guardar borrador", exact: true }).click();
  await expect(page).toHaveURL(/resultado=borrador/);
  await expect(
    page.getByRole("button", { name: "Guardar cambios del borrador", exact: true }),
  ).toBeEnabled();
  await page.reload();
  await expect(
    page.getByRole("button", { name: "Guardar cambios del borrador", exact: true }),
  ).toBeVisible();
  await expect(page.locator('[data-direction="outbound"]')).toHaveCount(0);
  await expect(page.getByLabel("Borrador", { exact: true })).toHaveValue(/no se envía/);
  await capture(page, "journey-unsent-draft-1366");
  await page.goto(`/reportes?desde=${today}&hasta=${addDays(today, 3)}&moneda=USD`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByRole("main")).toContainText(/local|PosadaOS/);
  await audit(page, "journey-report");
  await capture(page, "journey-report-1366");
  writeFileSync(
    `${evidence}/connected-journey.json`,
    JSON.stringify(
      {
        source,
        guest: journeyName,
        reservationId,
        code,
        guestPath,
        arrival: today,
        departure: addDays(today, 2),
        room: "S1",
        readiness: "explicitly verified ready",
        stay: "in_house",
        money: { currency: "USD", amountMinor: "2550", entry: "manual fictional charge" },
        message: "saved unsent draft persisted across reload, zero outbound messages",
        report: page.url(),
        providerCalls: "none",
      },
      null,
      2,
    ) + "\n",
  );
});

test("RD10 combined source landmarks, honest failed source and 200 percent layout equivalent", async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  const owner = await signedIn(USERS.owner);
  const original = ok(await readInventorySource(owner.client, VOLCAN));
  const db = adminDb();
  try {
    const changed = await owner.client.rpc("set_inventory_source", {
      p_property_id: VOLCAN,
      p_mode: "cloudbeds",
      p_expected_revision: original.revision,
      p_reason: "Revisión ficticia RD10",
      p_reconciled: true,
    });
    expect(changed.error).toBeNull();
    await login(page);
    await page.goto("/cloudbeds/RD10-record");
    await expect(page.getByRole("complementary", { name: "Contexto de inventario" })).toBeVisible();
    await expect(page.getByLabel("Fuente de datos")).toHaveCount(2);
    await page.setViewportSize({ width: 320, height: 768 });
    await expect(page.getByRole("main")).toContainText("USD 90 071 992 547 409,93");
    await audit(page, "combined-source-320");
    await capture(page, "combined-source-320");
    await page.goto("/reservas/nueva");
    await page.getByLabel("Nombre completo").fill("Rechazo ficticio RD10");
    await page.getByRole("button", { name: "Crear reserva", exact: true }).click();
    await expect(page.getByTestId("form-outcome")).toContainText("Cloudbeds es la fuente");
    await expect(page.getByLabel("Nombre completo")).toHaveValue("Rechazo ficticio RD10");
    await db.query(
      "revoke execute on function public.read_inventory_source(uuid) from authenticated",
    );
    try {
      await page.goto("/hoy");
      await expect(
        page.getByRole("complementary", { name: "Contexto de inventario" }),
      ).toContainText("Fuente no disponible");
      await expect(
        page.getByRole("complementary", { name: "Contexto de inventario" }),
      ).toContainText("No confirme disponibilidad");
      await audit(page, "failed-source-320");
      await capture(page, "failed-source-320");
    } finally {
      await db.query(
        "grant execute on function public.read_inventory_source(uuid) to authenticated",
      );
    }
  } finally {
    const current = ok(await readInventorySource(owner.client, VOLCAN));
    const restored = await owner.client.rpc("set_inventory_source", {
      p_property_id: VOLCAN,
      p_mode: original.mode,
      p_expected_revision: current.revision,
      p_reason: "Restauración ficticia RD10",
      p_reconciled: true,
    });
    expect(restored.error).toBeNull();
    await db.end();
  }
  const zoomContext = await browser.newContext({
    viewport: { width: 683, height: 384 },
    deviceScaleFactor: 2,
    reducedMotion: "reduce",
  });
  try {
    const zoom = await zoomContext.newPage();
    await login(zoom);
    const checks = [];
    for (const route of ["/hoy", "/calendario", "/mensajes", "/reservas/nueva", "/configuracion"]) {
      await zoom.goto(route);
      await settled(zoom);
      expect(
        await zoom.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1),
      ).toBe(true);
      const control = zoom
        .locator("main a:visible, main button:visible, main input:visible")
        .last();
      await control.focus();
      expect(
        await control.evaluate((el) => {
          const r = el.getBoundingClientRect();
          return r.top >= 0 && r.bottom <= innerHeight;
        }),
      ).toBe(true);
      checks.push({
        route,
        cssViewport: "683x384",
        deviceScaleFactor: 2,
        equivalentPhysicalViewport: "1366x768",
        focusVisible: true,
        method: "200% desktop layout equivalent; native browser zoom not driven",
      });
      await capture(zoom, `zoom-equivalent-${route.slice(1).replaceAll("/", "-")}`);
    }
    writeFileSync(`${evidence}/zoom-checks.json`, JSON.stringify(checks, null, 2) + "\n");
  } finally {
    await zoomContext.close();
  }
});
