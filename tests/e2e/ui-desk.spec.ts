import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { addDays, localToday } from "../../src/contracts/dates";
import {
  adminDb,
  newKey,
  ROOMS,
  signedIn,
  stay,
  TYPES,
  USERS,
  VOLCAN,
  PASSWORD,
} from "../integration/helpers";
import { readInventorySource } from "../../src/modules/cloudbeds/source";

const evidence = "docs/design/redesign-2026-11-15/implementation/RD02";
// Release only this visual journey's own pending fixtures through the public module.
// An unassigned reservation consumes type capacity even while a physical room is free.
const ownedReservations: string[] = [];
test.afterEach(async () => {
  const ids = ownedReservations.splice(0);
  if (!ids.length) return;
  const reception = await signedIn(USERS.reception);
  for (const reservationId of ids) {
    const detail = await reception.service.getReservation(reservationId);
    expect(detail.status).toBe("ok");
    if (detail.status !== "ok")
      throw new Error("No se pudo leer la reserva ficticia para aislar la prueba.");
    const cancelled = await reception.service.cancelReservation({
      reservationId,
      expectedRevision: detail.data.revision,
      idempotencyKey: newKey("bosque-cleanup"),
      reason: "Aislamiento de prueba ficticia Bosque",
    });
    expect(cancelled.status).toBe("ok");
  }
});
async function signIn(page: Page, email: string = USERS.reception) {
  await page.goto("/ingresar");
  await page.getByLabel("Correo electrónico").fill(email);
  await page.getByLabel("Contraseña").fill(PASSWORD);
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page).toHaveURL(/\/hoy/);
}
async function accessible(page: Page) {
  const result = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(
    result.violations.map((v) => ({ id: v.id, targets: v.nodes.map((n) => n.target) })),
  ).toEqual([]);
}
async function capture(page: Page, label: string) {
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByText("Cargando…", { exact: true })).toHaveCount(0);
  if (label.startsWith("calendar"))
    await expect(
      page.getByRole("region", { name: "Calendario por habitación y fecha" }),
    ).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: `${evidence}/${label}.png`, fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
}

test("RD02 reception register, retained calendar filters, keyboard preview and reflow", async ({
  page,
}) => {
  test.setTimeout(180_000);
  const today = localToday("America/Costa_Rica");
  await signIn(page);
  const checkedInBefore = await page.getByTestId("occupied-local-rooms").innerText();
  expect(checkedInBefore).toMatch(/^\d+$/);
  const weekBefore = (await page.getByTestId(`week-${today}`).innerText()).split(" / ").map(Number);
  const reception = await signedIn(USERS.reception);
  const guest = "María Fernanda Rodríguez Villalobos de los Ángeles · Ficción RD02";
  const created = await reception.service.createReservation({
    idempotencyKey: newKey("rd02-desk"),
    source: "phone",
    guest: { fullName: guest },
    items: [stay(TYPES.standard, today, addDays(today, 3), { roomId: ROOMS.std101 })],
  });
  expect(created.status).toBe("ok");
  if (created.status === "ok") ownedReservations.push(created.data.reservationId);
  const unassigned = await reception.service.createReservation({
    idempotencyKey: newKey("rd02-unassigned"),
    source: "phone",
    guest: { fullName: "Julián Antonio de la Cruz Hernández · Ficción RD02" },
    items: [stay(TYPES.family, today, addDays(today, 2))],
  });
  expect(unassigned.status).toBe("ok");
  if (unassigned.status === "ok") ownedReservations.push(unassigned.data.reservationId);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.reload();
  // A pending assigned stay plus an unassigned stay are demand, not physical check-ins.
  await expect(page.getByTestId("occupied-local-rooms")).toHaveText(checkedInBefore);
  await expect(page.getByTestId(`week-${today}`)).toHaveText(
    `${weekBefore[0]! + 2} / ${weekBefore[1]}`,
  );
  const row = page.getByRole("row", { name: new RegExp(guest) });
  await expect(row).toContainText("101");
  await expect(row).toContainText("3 noches");
  const preview = row.getByRole("button", { name: /Vista rápida/ });
  await expect(preview).toBeEnabled();
  await preview.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(
    page.getByRole("dialog").getByRole("link", { name: "Abrir detalle completo" }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(preview).toBeFocused();
  await expect(page.getByTestId("count-llegadas")).toHaveAttribute("aria-current", "true");
  for (const width of [1440, 1366, 1024, 390, 320]) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 768 });
    await capture(page, `hoy-${width}`);
    if (width === 1366 || width === 320) await accessible(page);
  }
  await page.setViewportSize({ width: 1366, height: 768 });
  await page.goto(`/calendario?desde=${today}&dias=7&estado=confirmed&vista=sin-asignar`);
  await expect(page.getByRole("checkbox", { name: "Solo sin asignar" })).toBeChecked();
  await expect(page.getByTestId("unassigned-FAM")).toContainText("Julián Antonio");
  const calendarPreview = page
    .getByTestId("stay-list")
    .getByRole("button", { name: /Vista rápida/ })
    .first();
  await expect(calendarPreview).toBeEnabled();
  await calendarPreview.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog").getByRole("link", { name: "Asignar o mover" })).toHaveCount(
    0,
  );
  await page.keyboard.press("Escape");
  await expect(calendarPreview).toBeFocused();
  await expect(page).toHaveURL(/dias=7&estado=confirmed&vista=sin-asignar/);
  await page.goto(`/calendario?desde=${today}&dias=7`);
  const bar = page.getByTestId("room-row-101").getByTestId("calendar-entry");
  await expect(bar).toContainText(guest);
  await expect(bar).toHaveCSS("grid-column-start", "2");
  await expect(bar).toHaveCSS("grid-column-end", "5");
  for (const width of [1440, 1366, 1024, 390, 320]) {
    await page.setViewportSize({ width, height: width === 1440 ? 900 : 768 });
    await capture(page, `calendar-${width}`);
    if (width === 1366 || width === 320) await accessible(page);
  }
  const timetable = page.getByRole("region", { name: "Calendario por habitación y fecha" });
  await timetable.focus();
  await page.keyboard.press("ArrowRight");
  await expect.poll(() => timetable.evaluate((e) => e.scrollLeft)).toBeGreaterThan(0);
  await capture(page, "calendar-scrolled-320");
});

test("RD02 mirror keeps negative and huge exact source money, stale coverage, and property isolation", async ({
  page,
  browser,
}) => {
  test.setTimeout(180_000);
  const today = localToday("America/Costa_Rica");
  const db = adminDb();
  const owner = await signedIn(USERS.owner);
  const source = await readInventorySource(owner.client, VOLCAN);
  expect(source.status).toBe("ok");
  if (source.status !== "ok") throw new Error("Source unavailable");
  const sourceResult = await owner.client.rpc("set_inventory_source", {
    p_property_id: VOLCAN,
    p_mode: "cloudbeds",
    p_expected_revision: source.data.revision,
    p_reason: "Fictional RD02 source review",
    p_reconciled: true,
  });
  expect(sourceResult.error).toBeNull();
  try {
    await db.query(
      "update public.cloudbeds_sync_runs set finished_at='2020-01-01T00:00:00Z' where property_id=$1",
      [VOLCAN],
    );
    for (const [id, amount, currency] of [
      ["RD02-negative", "-1250000", "CRC"],
      ["RD02-huge", "9007199254740993", "USD"],
      ["RD02-unknown", null, null],
    ] as const) {
      await db.query(
        `insert into public.cloudbeds_reservations(property_id,cloudbeds_id,sub_reservation_id,guest_name,status,arrival,departure,adults,room_name,room_type_name,balance_minor,balance_currency,balance_source,source_currency,date_modified,synced_at) values($1,$2,'segmento-A','Ana Sofía Méndez Solórzano · Ficción RD02','confirmed',$3,$4,2,'HABITACIÓN SIN MAPA','Tipo sin mapa',$5,$6,$7,$6,now(),'2020-01-01T00:00:00Z') on conflict(property_id,cloudbeds_id,sub_reservation_id) do update set balance_minor=excluded.balance_minor`,
        [
          VOLCAN,
          id,
          today,
          addDays(today, 2),
          amount,
          currency,
          amount === null ? "-12,50" : amount,
        ],
      );
    }
    await db.query(
      `insert into public.cloudbeds_reservations(property_id,cloudbeds_id,sub_reservation_id,guest_name,status,arrival,departure,adults,room_name,room_type_name,balance_minor,balance_currency,balance_source,source_currency,date_modified,synced_at)
      select property_id,cloudbeds_id,'segmento-B',guest_name,status,arrival+1,departure+1,adults,'SEGUNDA HABITACIÓN',room_type_name,balance_minor,balance_currency,balance_source,source_currency,date_modified,synced_at from public.cloudbeds_reservations where property_id=$1 and cloudbeds_id='RD02-negative' and sub_reservation_id='segmento-A' on conflict do nothing`,
      [VOLCAN],
    );
    await signIn(page);
    await expect(
      page.getByText("Copia desactualizada o sin verificar", { exact: true }),
    ).toBeVisible();
    await expect(page.getByTestId("count-llegadas")).toContainText("parcial");
    await page.goto(`/calendario?desde=${today}&dias=7`);
    await expect(page.getByTestId("unmapped-room").first()).toContainText("Sin correspondencia");
    await expect(
      page.getByText("Los espacios vacíos son desconocidos", { exact: false }),
    ).toBeVisible();
    await page.goto("/cloudbeds/RD02-negative");
    await expect(page.getByText(/-₡12\s500,00/)).toBeVisible();
    await expect(page.getByText("SEGUNDA HABITACIÓN", { exact: true })).toBeVisible();
    await expect(
      page.getByText("Copia desactualizada o sin verificar", { exact: true }),
    ).toBeVisible();
    for (const width of [1366, 390, 320]) {
      await page.setViewportSize({ width, height: 768 });
      await capture(page, `cloudbeds-${width}`);
      await accessible(page);
    }
    await page.goto("/cloudbeds/RD02-huge");
    await expect(page.getByText("USD 90 071 992 547 409,93", { exact: true })).toBeVisible();
    await capture(page, "cloudbeds-huge-320");
    await accessible(page);
    await page.goto("/cloudbeds/RD02-unknown");
    await expect(
      page.getByText("Saldo desconocido o moneda sin verificar", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText(/Evidencia sin verificar: moneda desconocida -12,50/),
    ).toBeVisible();
    await capture(page, "cloudbeds-unknown-320");
    const other = await browser.newContext();
    const otherPage = await other.newPage();
    await signIn(otherPage, USERS.otherReception);
    await otherPage.goto("/cloudbeds/RD02-negative");
    await expect(otherPage.getByRole("heading", { name: /Ana Sofía/ })).toHaveCount(0);
    await other.close();
  } finally {
    const current = await readInventorySource(owner.client, VOLCAN);
    if (current.status === "ok")
      await owner.client.rpc("set_inventory_source", {
        p_property_id: VOLCAN,
        p_mode: source.data.mode,
        p_expected_revision: current.data.revision,
        p_reason: "Fictional RD02 cleanup",
        p_reconciled: true,
      });
    await db.end();
  }
});
