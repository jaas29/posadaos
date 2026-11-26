import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { mkdir, writeFile } from "node:fs/promises";
import { addDays, localToday } from "../../src/contracts/dates";
import type { OperationResult } from "../../src/contracts/result";
import { createExperienceService } from "../../src/modules/experiences";
import { createFinanceService } from "../../src/modules/finance";
import { adminDb, newKey, signedIn, stay, TYPES, USERS } from "../integration/helpers";

const evidence = "docs/design/redesign-2026-11-15/implementation/RD07";
const longName =
  "María Fernanda Rodríguez Villalobos de los Ángeles y Julián Antonio de la Cruz Hernández";
const staffNote =
  "INTERNO-RD07: Coordinar liquidación privada con proveedor; no entregar al huésped.";
const volcano = "51000000-0000-4000-8000-000000000001";
const waterfall = "51000000-0000-4000-8000-000000000003";
function ok<T>(result: OperationResult<T>): T {
  if (result.status !== "ok") throw new Error(JSON.stringify(result));
  return result.data;
}
async function signIn(page: Page, email: string = USERS.reception) {
  await page.context().clearCookies();
  await page.goto("/ingresar");
  await page.getByLabel("Correo electrónico").fill(email);
  await page.getByLabel("Contraseña").fill("Demo-Posada-2026");
  await page.getByRole("button", { name: "Ingresar", exact: true }).click();
  await expect(page).toHaveURL(/\/hoy/);
}
async function review(page: Page, name: string, widths = [1366, 390, 320]) {
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  for (const width of widths) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 768 });
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
      .toBe(true);
    if (width === 1366 || width === 320) {
      const result = await new AxeBuilder({ page }).analyze();
      await writeFile(
        `${evidence}/axe-${name}-${width}.json`,
        JSON.stringify(
          {
            route: new URL(page.url()).pathname,
            viewport: width,
            violations: result.violations,
            incomplete: result.incomplete.map((item) => ({
              id: item.id,
              targets: item.nodes.map((node) => node.target),
            })),
            passedRules: result.passes.length,
          },
          null,
          2,
        ),
      );
      expect(
        result.violations.map((v) => ({ id: v.id, targets: v.nodes.map((n) => n.target) })),
      ).toEqual([]);
    }
    await page.screenshot({ path: `${evidence}/${name}-${width}.png`, fullPage: true });
  }
}

test("RD07: five routes preserve supplier states, exact money, keyboard recovery, reflow and guest-safe print", async ({
  page,
}) => {
  test.setTimeout(240_000);
  await mkdir(evidence, { recursive: true });
  const db = adminDb();
  try {
    const session = await signedIn(USERS.reception);
    const exp = createExperienceService(session.client, session.actor, {
      finance: createFinanceService(session.client, session.actor),
      reservations: session.service,
    });
    const arrival = addDays(localToday("America/Costa_Rica"), 220);
    const reservationId = ok(
      await session.service.createReservation({
        idempotencyKey: newKey("rd07-stay"),
        source: "phone",
        guest: { fullName: longName, email: "rd07-fictional@example.test" },
        items: [stay(TYPES.standard, arrival, addDays(arrival, 4))],
      }),
    ).reservationId;
    const reservation = ok(await session.service.getReservation(reservationId));
    const pending = ok(
      await exp.request({
        idempotencyKey: newKey("rd07-pending"),
        reservationId,
        guestId: reservation.guest.id,
        itemId: volcano,
        serviceDate: addDays(arrival, 1),
        startTime: "08:00",
        pax: 2,
        notes: staffNote,
      }),
    );
    const confirmed = ok(
      await exp.request({
        idempotencyKey: newKey("rd07-confirmed"),
        reservationId,
        itemId: waterfall,
        serviceDate: addDays(arrival, 2),
        startTime: "10:00",
        pax: 2,
      }),
    );
    ok(
      await exp.confirm({
        idempotencyKey: newKey("rd07-confirm"),
        bookingId: confirmed.bookingId,
        expectedRevision: confirmed.revision,
        supplierReference: "PROVEEDOR-FICTICIO-RD07",
      }),
    );
    const cancelled = ok(
      await exp.request({
        idempotencyKey: newKey("rd07-cancelled"),
        reservationId,
        itemId: volcano,
        serviceDate: addDays(arrival, 3),
        startTime: "09:00",
        pax: 1,
      }),
    );
    ok(
      await exp.cancel({
        idempotencyKey: newKey("rd07-cancel"),
        bookingId: cancelled.bookingId,
        expectedRevision: cancelled.revision,
        reason: "Cancelación ficticia RD07",
      }),
    );
    // Exact large snapshots and a negative commission are fictional display stress data.
    await db.query(
      "update public.experience_bookings set pickup_location=null,pickup_time=null,total_minor=9007199254740993,supplier_cost_total_minor=9007199254741993 where id=$1",
      [pending.bookingId],
    );
    await signIn(page);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/experiencias?estado=requested");
    await expect(page.getByTestId("experience-list")).toContainText(longName);
    await expect(page.getByTestId("experience-list")).toContainText("Recogida por confirmar");
    await expect(page.getByTestId("experience-list")).not.toContainText("PROVEEDOR-FICTICIO-RD07");
    await review(page, "register", [1440, 1366, 1024, 390, 320]);
    await page.goto(`/experiencias/${pending.bookingId}`);
    await expect(page.getByTestId("booking-total")).toHaveText("USD 90 071 992 547 409,93");
    await expect(page.getByLabel("Venta y costo")).toContainText("USD −10,00");
    await expect(page.getByTestId("charge-state")).toHaveAttribute("data-state", "not_due");
    await review(page, "pending-detail", [1440, 1366, 1024, 390, 320]);
    await page.goto(`/experiencias/${confirmed.bookingId}`);
    await expect(
      page.getByText("Referencia proveedor: PROVEEDOR-FICTICIO-RD07", { exact: true }),
    ).toBeVisible();
    await expect(page.getByTestId("charge-state")).toHaveAttribute("data-state", "pending");
    await review(page, "confirmed-detail");
    await page.goto(`/experiencias/${cancelled.bookingId}`);
    await expect(page.getByTestId("booking-status").first()).toHaveAttribute(
      "data-status",
      "cancelled",
    );
    await review(page, "cancelled-detail", [1366, 320]);
    await page.goto("/experiencias/nueva");
    await review(page, "reservation-selection");
    await page.getByLabel("Código, nombre, correo o teléfono").fill(reservation.code);
    await page.getByLabel("Código, nombre, correo o teléfono").press("Enter");
    await expect(
      page.getByRole("link", { name: `Solicitar para ${reservation.code}` }),
    ).toBeVisible();
    await review(page, "reservation-results", [1366, 320]);
    await page.getByLabel("Código, nombre, correo o teléfono").focus();
    await page.keyboard.press("Tab");
    await expect(page.getByRole("button", { name: "Buscar reserva", exact: true })).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(
      page.getByRole("link", { name: `Solicitar para ${reservation.code}` }),
    ).toBeFocused();
    await page.keyboard.press("Enter");
    await page.getByLabel("Tour o traslado").focus();
    await expect(page.getByLabel("Tour o traslado")).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(page.getByLabel("Huésped", { exact: true })).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(page.getByLabel("Tour o traslado")).toBeFocused();
    // Playwright's selectOption exercises the native select's input/change path;
    // this macOS runner does not commit native picker choices through key injection.
    await page.getByLabel("Tour o traslado").selectOption(volcano);
    await expect(page.getByLabel("Revisión del servicio")).toContainText("USD 50,00");
    await review(page, "request", [1366, 1024, 390, 320]);
    await page.getByLabel("Fecha del servicio").fill(addDays(arrival, 1));
    await page.getByLabel("Hora de inicio").fill("08:00");
    await page.getByLabel("Personas", { exact: true }).fill("13");
    await page.getByRole("button", { name: "Registrar solicitud", exact: true }).click();
    await expect(page.getByTestId("exp-outcome")).toContainText("No hay cupo suficiente");
    await expect(page.getByTestId("exp-outcome")).toBeFocused();
    await expect(page.getByLabel("Personas", { exact: true })).toHaveValue("13");
    await review(page, "capacity-error", [1366, 320]);
    await page.goto("/experiencias/catalogo");
    await expect(page.getByRole("form", { name: "Nuevo servicio", exact: true })).toHaveCount(0);
    await review(page, "catalog-readonly");
    await page.getByLabel("Servicio o proveedor", { exact: true }).fill("NO-EXISTE-RD07");
    await page.getByRole("button", { name: "Buscar servicios", exact: true }).click();
    await expect(page.getByTestId("catalog")).toContainText("No hay servicios para esta búsqueda");
    await review(page, "catalog-empty", [320]);
    await signIn(page, USERS.owner);
    await page.goto("/experiencias/catalogo");
    await review(page, "catalog-owner", [1440, 1366, 1024, 390, 320]);
    await page.goto(`/experiencias/itinerario/${reservationId}`);
    await expect(page.getByTestId("staff-itinerary-notes")).toHaveText(
      `Notas del personal: ${staffNote}`,
    );
    await expect(page.getByTestId("itinerary-item")).toHaveCount(2);
    await review(page, "itinerary", [1440, 1366, 390, 320]);
    await page.emulateMedia({ media: "print" });
    await expect(page.getByTestId("staff-itinerary-notes")).toBeHidden();
    await expect(page.getByRole("button", { name: "Imprimir itinerario" })).toBeHidden();
    await expect(page.locator(".staff-header")).toBeHidden();
    await expect(page.locator(".source-notice")).toBeHidden();
    await expect(page.getByText("Canceladas o rechazadas (solo personal)")).toBeHidden();
    await expect(
      page.getByText("Pendiente de confirmación del proveedor", { exact: true }),
    ).toBeVisible();
    await expect(page.getByTestId("itinerary-item").first()).toContainText("Hora por confirmar");
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.screenshot({ path: `${evidence}/itinerary-print.png`, fullPage: true });
    await page.pdf({ path: `${evidence}/itinerary.pdf`, format: "A4", printBackground: true });
    await writeFile(
      `${evidence}/print-visibility.json`,
      JSON.stringify(
        await page.evaluate(() => ({
          shell: getComputedStyle(document.querySelector(".staff-header")!).display,
          notes: getComputedStyle(document.querySelector('[data-testid="staff-itinerary-notes"]')!)
            .display,
          itinerary: getComputedStyle(document.querySelector("[data-experience-itinerary]")!)
            .display,
        })),
        null,
        2,
      ),
    );
    await page.emulateMedia({ media: "screen" });
    await db.query("revoke select on public.experience_bookings from authenticated");
    try {
      await page.goto("/experiencias?estado=requested");
      await expect(
        page.getByText("No se pudieron consultar las experiencias", { exact: true }),
      ).toBeVisible();
      await expect(page.getByRole("combobox", { name: "Estado", exact: true })).toHaveValue(
        "requested",
      );
      await review(page, "failed-read", [1366, 320]);
    } finally {
      await db.query("grant select on public.experience_bookings to authenticated");
    }
    await signIn(page, USERS.otherReception);
    await page.goto(`/experiencias/${pending.bookingId}`);
    await expect(page.getByText("Experiencia no disponible", { exact: true })).toBeVisible();
    await expect(page.getByText(staffNote, { exact: true })).toHaveCount(0);
    await review(page, "property-denied", [1366, 320]);
  } finally {
    await db.end();
  }
});

test("RD07 source uncertainty, stale API-copy date, empty itinerary and denied writes remain explicit", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const db = adminDb();
  const propertyId = "10000000-0000-4000-8000-000000000001";
  const saved = await db.query(
    "select mode,revision from public.inventory_sources where property_id=$1",
    [propertyId],
  );
  let runId: string | undefined;
  const syncHistory = await db.query(
    "select to_jsonb(run) as record from public.cloudbeds_sync_runs run where property_id=$1",
    [propertyId],
  );
  try {
    await db.query("delete from public.cloudbeds_sync_runs where property_id=$1", [propertyId]);
    await signIn(page);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await db.query(
      "revoke execute on function public.read_inventory_source(uuid) from authenticated",
    );
    try {
      await page.goto("/experiencias");
      await expect(
        page.getByRole("complementary", { name: "Contexto de inventario" }),
      ).toContainText("Fuente de inventario desconocida");
      await review(page, "source-failed", [1366, 320]);
    } finally {
      await db.query(
        "grant execute on function public.read_inventory_source(uuid) to authenticated",
      );
    }
    await db.query(
      "insert into public.inventory_sources(property_id,mode,revision) values($1,'cloudbeds',1) on conflict(property_id) do update set mode='cloudbeds'",
      [propertyId],
    );
    await page.reload();
    const source = page.getByRole("complementary", { name: "Contexto de inventario" });
    await expect(source).toContainText("Copia API");
    await expect(source).toContainText("Cobertura no verificada");
    await expect(source).toContainText("Fecha desconocida");
    await review(page, "source-unknown", [1366, 320]);
    runId = (
      await db.query(
        "insert into public.cloudbeds_sync_runs(property_id,status,requests,reservations,finished_at) values($1,'ok',0,0,'2020-01-01T00:00:00Z') returning id",
        [propertyId],
      )
    ).rows[0].id;
    await page.reload();
    await expect(source).toContainText("2020-01-01T00:00:00+00:00");
    await expect(source).toContainText("Cobertura no verificada");
    await review(page, "source-stale", [1366, 320]);
    await db.query("update public.inventory_sources set mode='posadaos' where property_id=$1", [
      propertyId,
    ]);
    const session = await signedIn(USERS.reception);
    const arrival = addDays(localToday("America/Costa_Rica"), 230);
    const id = ok(
      await session.service.createReservation({
        idempotencyKey: newKey("rd07-empty"),
        source: "phone",
        guest: { fullName: "Huésped Ficticio Sin Servicios", email: "rd07-empty@example.test" },
        items: [stay(TYPES.standard, arrival, addDays(arrival, 2))],
      }),
    ).reservationId;
    await page.goto(`/experiencias/itinerario/${id}`);
    await expect(
      page.getByText("No hay tours ni traslados en este itinerario.", { exact: true }),
    ).toBeVisible();
    await review(page, "itinerary-empty", [1366, 320]);
    await db.query("revoke select on public.reservation_guests from authenticated");
    try {
      await page.goto(`/experiencias/nueva?reserva=${id}`);
      await expect(
        page.getByText("No se pudieron consultar los huéspedes vinculados.", { exact: false }),
      ).toBeVisible();
      await expect(page.getByLabel("Huésped", { exact: true })).toHaveValue("");
      await review(page, "request-partial-guests", [1366, 320]);
    } finally {
      await db.query("grant select on public.reservation_guests to authenticated");
    }
    const active = (
      await db.query("select active from public.experience_items where id=$1", [volcano])
    ).rows[0].active;
    await db.query("update public.experience_items set active=false where id=$1", [volcano]);
    try {
      await page.goto("/experiencias/catalogo?q=Caminata");
      await expect(page.getByTestId("catalog")).toContainText("Inactivo");
      await review(page, "catalog-inactive", [1366, 320]);
    } finally {
      await db.query("update public.experience_items set active=$2 where id=$1", [volcano, active]);
    }

    await db.query(
      "delete from public.role_permissions where role='reception' and permission='operations.manage'",
    );
    try {
      await page.goto(`/experiencias/nueva?reserva=${id}`);
      await expect(
        page.getByText("Su rol no puede gestionar tours ni traslados en este hotel.", {
          exact: true,
        }),
      ).toBeVisible();
      await expect(page.getByRole("button", { name: "Registrar solicitud" })).toHaveCount(0);
      await review(page, "write-denied", [1366, 320]);
    } finally {
      await db.query(
        "insert into public.role_permissions(role,permission) values('reception','operations.manage') on conflict do nothing",
      );
    }
  } finally {
    if (runId) await db.query("delete from public.cloudbeds_sync_runs where id=$1", [runId]);
    await db.query(
      "insert into public.cloudbeds_sync_runs select * from jsonb_populate_recordset(null::public.cloudbeds_sync_runs, $1::jsonb)",
      [JSON.stringify(syncHistory.rows.map((row) => row.record))],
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
