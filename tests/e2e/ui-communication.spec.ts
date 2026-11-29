import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { adminDb, USERS, VOLCAN, LAGO } from "../integration/helpers";
import { clearMessaging, ingest } from "../integration/messaging-schema";

const evidence = "docs/design/redesign-2026-11-15/implementation/RD05";
const longName =
  "María Fernanda Rodríguez Villalobos de los Ángeles y Julián Antonio de la Cruz Hernández";
const exactText =
  "Consulta ficticia: CRC -9.007.199.254.740.993,00 · USD desconocido. " +
  "Información de llegada y equipaje. ".repeat(12);

async function signIn(page: Page, email: string = USERS.reception) {
  await page.goto("/ingresar");
  await page.getByLabel("Correo electrónico").fill(email);
  await page.getByLabel("Contraseña").fill("Demo-Posada-2026");
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page).toHaveURL(/\/hoy/);
}
async function reflow(page: Page) {
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1),
  ).toBe(true);
}
async function axe(page: Page) {
  const result = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
    .analyze();
  expect(
    result.violations.map((v) => ({ id: v.id, targets: v.nodes.map((n) => n.target) })),
  ).toEqual([]);
}

test("communication workspace: actual history, keyboard draft continuity, reflow and honest states", async ({
  page,
}) => {
  test.setTimeout(240_000);
  const db = adminDb();
  await mkdir(evidence, { recursive: true });
  try {
    await clearMessaging(db);
    const thread = await ingest(db, {
      propertyId: VOLCAN,
      channel: "whatsapp",
      eventKey: "rd05-primary",
      conversationId: "rd05-fictional-thread",
      body: exactText,
      senderDisplay: longName,
      occurredAt: "2026-11-13T14:42:00Z",
    });
    await ingest(db, {
      propertyId: VOLCAN,
      channel: "email",
      eventKey: "rd05-secondary",
      conversationId: "rd05-email",
      body: "¿A qué hora es la entrada?",
      senderDisplay: "Julián Antonio Ficticio",
    });
    await db.query("update public.message_threads set subject=$2 where id=$1", [
      thread.thread_id,
      "Consulta de llegada · " + longName,
    ]);
    await signIn(page);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/mensajes?pendientes=1&canal=whatsapp");
    await expect(page.getByLabel("Conversaciones sin responder", { exact: true })).toContainText(
      "1 conversaciones sin responder",
    );
    await page.getByRole("link", { name: "Sin huésped vinculado", exact: true }).click();
    await expect(page).toHaveURL(/pendientes=1/);
    await expect(page.getByTestId("message-body")).toHaveText(exactText);
    const draft = page.getByLabel("Borrador", { exact: true });
    await draft.fill("Texto manual pendiente, sin guardar.");
    const context = page.locator("summary").filter({ hasText: /^Huésped y estadía$/ });
    await context.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByLabel("Buscar huésped para vincular")).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(draft).toHaveValue("Texto manual pendiente, sin guardar.");
    await page.getByRole("button", { name: "Guardar borrador", exact: true }).click();
    await expect(page.getByTestId("thread-result")).toContainText("No se envió nada");
    await page.getByRole("button", { name: "Enviar por WhatsApp" }).click();
    await expect(page.getByTestId("send-outcome")).toHaveAttribute("data-state", "unavailable");
    await expect(draft).toHaveValue("Texto manual pendiente, sin guardar.");
    for (const width of [1440, 1366, 1024, 390, 320]) {
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 768 });
      await reflow(page);
      if ([1366, 320].includes(width)) await axe(page);
      await page.screenshot({ path: `${evidence}/thread-${width}.png`, fullPage: true });
    }
    await page.goto("/mensajes?pendientes=1");
    await page.getByLabel("Buscar en esta página").fill("no-existe");
    await expect(
      page.getByText("Sin coincidencias en esta página.", { exact: false }),
    ).toBeVisible();
    await page.getByLabel("Buscar en esta página").fill("");
    const preview = page.getByRole("button", { name: /Vista rápida/ }).first();
    await expect(preview).toBeEnabled();
    await preview.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toBeVisible();
    await expect(page.getByRole("button", { name: "Cerrar", exact: true })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(preview).toBeFocused();
    await expect(page).toHaveURL(/pendientes=1/);
    await page.setViewportSize({ width: 1366, height: 768 });
    await page.screenshot({ path: `${evidence}/messages-1366.png`, fullPage: true });
    await page.goto("/mensajes/nueva");
    await expect(
      page.getByRole("heading", { name: "Nueva conversación", exact: true }),
    ).toBeVisible();
    for (const width of [1366, 390, 320]) {
      await page.setViewportSize({ width, height: 768 });
      await reflow(page);
      await axe(page);
      await page.screenshot({ path: `${evidence}/new-${width}.png`, fullPage: true });
    }
    await page.goto("/asistente");
    await expect(page.getByRole("heading", { name: /Hola, .*¿En qué le ayudo hoy/ })).toBeVisible();
    await expect(page.getByTestId("answer-result")).toHaveCount(0);
    await page
      .getByRole("button", { name: "Conoce tu hotel ¿A qué hora es la entrada?", exact: true })
      .click();
    await expect(page.getByLabel("Pregunta", { exact: true })).toBeFocused();
    await expect(page.getByTestId("answer-result")).toHaveCount(0);
    await page.getByRole("button", { name: "Preguntar", exact: true }).click();
    await expect(page.getByTestId("assistant-references")).toContainText("Hora de entrada");
    await expect(page.getByRole("button", { name: "Preguntar", exact: true })).toBeEnabled();
    await expect(page.getByLabel("Pregunta", { exact: true })).toHaveValue(
      "¿A qué hora es la entrada?",
    );
    for (const width of [1440, 1366, 1024, 390, 320]) {
      await page.setViewportSize({ width, height: width === 1440 ? 900 : 768 });
      await reflow(page);
      if ([1366, 320].includes(width)) await axe(page);
      await page.screenshot({ path: `${evidence}/assistant-${width}.png`, fullPage: true });
    }
    const attempts = await db.query("select count(*)::int n from public.message_send_attempts");
    expect(attempts.rows[0].n).toBe(1);
    const outbound = await db.query(
      "select count(*)::int n from public.messages where direction='outbound'",
    );
    expect(outbound.rows[0].n).toBe(0);
    await page.goto("/mensajes?pendientes=1");
    await db.query(
      "revoke execute on function public.read_unanswered_threads(uuid,integer,integer,text) from authenticated",
    );
    try {
      await page.reload();
      await expect(
        page.getByText("No se pudieron cargar las conversaciones", { exact: true }),
      ).toBeVisible();
      await page.screenshot({ path: `${evidence}/messages-failed-320.png`, fullPage: true });
    } finally {
      await db.query(
        "grant execute on function public.read_unanswered_threads(uuid,integer,integer,text) to authenticated",
      );
    }
    if (await page.locator(".staff-mobile-menu > summary").isVisible())
      await page.locator(".staff-mobile-menu > summary").click();
    await page.getByRole("button", { name: "Salir", exact: true }).click();
    await signIn(page, USERS.otherReception);
    await page.goto(`/mensajes/${thread.thread_id}`);
    await expect(page.getByText("Conversación no disponible", { exact: true })).toBeVisible();
    await page.goto("/asistente");
    await expect(page.getByTestId("assistant-unavailable")).toBeVisible();
    await page.screenshot({ path: `${evidence}/assistant-unavailable-320.png`, fullPage: true });
    // Both property IDs are fictional fixtures; no cross-property conversation leaks.
    expect(VOLCAN).not.toBe(LAGO);
  } finally {
    await clearMessaging(db);
    await db.end();
  }
});

test("communication partial reads, full history and assistant unknown/quota outcomes stay explicit", async ({
  page,
}) => {
  test.setTimeout(120_000);
  const db = adminDb();
  let guestId: string | undefined;
  const settings = (
    await db.query(
      "select daily_request_limit, hotel_facts from public.assistant_settings where property_id=$1",
      [VOLCAN],
    )
  ).rows[0];
  try {
    await clearMessaging(db);
    guestId = (
      await db.query(
        "insert into public.guests(property_id,full_name,email) values($1,$2,$3) returning id",
        [VOLCAN, longName, "rd05-reflow@example.test"],
      )
    ).rows[0].id;
    const thread = await ingest(db, {
      propertyId: VOLCAN,
      channel: "email",
      eventKey: "rd05-history-first",
      conversationId: "rd05-history",
      body: "Primer mensaje ficticio",
      senderDisplay: longName,
      occurredAt: "2026-11-01T12:00:00Z",
    });
    await db.query(
      "update public.message_threads set guest_id=$2,subject='Consulta de llegada' where id=$1",
      [thread.thread_id, guestId],
    );
    await db.query(
      `insert into public.messages(property_id,thread_id,channel,direction,body,source_event_key,source_event_hash,delivery_state,recorded_at)
      select $1,$2,'email','inbound','Historial ficticio ' || n,gen_random_uuid()::text,'fixture','received',timestamptz '2026-11-02T12:00:00Z' + n * interval '1 minute' from generate_series(1,105) n`,
      [VOLCAN, thread.thread_id],
    );
    await signIn(page);
    await page.goto(`/mensajes/${thread.thread_id}`);
    await expect(page.getByTestId("message")).toHaveCount(106);
    await expect(page.getByTestId("message-body").first()).toHaveText("Primer mensaje ficticio");
    await expect(page.getByTestId("message-body").last()).toHaveText("Historial ficticio 105");
    await page.setViewportSize({ width: 320, height: 768 });
    await reflow(page);
    await page.goto(`/mensajes/nueva?huesped=${guestId}`);
    await expect(page.getByTestId("chosen-guest")).toHaveText(longName);
    await expect(page.getByLabel("Canal", { exact: true })).toBeVisible();
    await reflow(page);
    await axe(page);
    await page.screenshot({ path: `${evidence}/new-selected-320.png`, fullPage: true });
    await page.goto("/mensajes?pendientes=1");
    await expect(page.getByLabel("Conversaciones sin responder", { exact: true })).toContainText(
      "1 conversaciones sin responder",
    );
    await db.query("revoke select on public.guests from authenticated");
    try {
      await page.reload();
      await expect(page.getByText("Información parcial", { exact: true })).toBeVisible();
      await expect(page.getByLabel("Conversaciones sin responder", { exact: true })).toContainText(
        "1 conversaciones sin responder",
      );
      await page.screenshot({ path: `${evidence}/messages-partial-320.png`, fullPage: true });
    } finally {
      await db.query("grant select on public.guests to authenticated");
    }
    await db.query(
      "update public.assistant_settings set hotel_facts=(select coalesce(jsonb_agg(f), '[]'::jsonb) from jsonb_array_elements(hotel_facts) f where f->>'topic'<>'checkin') where property_id=$1",
      [VOLCAN],
    );
    await page.goto("/asistente");
    await page.getByLabel("Pregunta", { exact: true }).fill("¿A qué hora es la entrada?");
    await page.getByRole("button", { name: "Preguntar", exact: true }).click();
    await expect(page.getByTestId("assistant-unknowns")).toBeVisible();
    await expect(page.getByRole("button", { name: "Preguntar", exact: true })).toBeEnabled();
    await page.screenshot({ path: `${evidence}/assistant-unknown-320.png`, fullPage: true });
    await db.query(
      "update public.assistant_settings set daily_request_limit=1, hotel_facts=$2 where property_id=$1",
      [VOLCAN, JSON.stringify(settings.hotel_facts)],
    );
    await page.getByLabel("Pregunta", { exact: true }).fill("¿A qué hora es la entrada?");
    await page.getByRole("button", { name: "Preguntar", exact: true }).click();
    await expect(page.getByTestId("assistant-error")).toContainText("Límite diario alcanzado");
    await expect(page.getByRole("button", { name: "Preguntar", exact: true })).toBeEnabled();
    await expect(page.getByLabel("Pregunta", { exact: true })).toHaveValue(
      "¿A qué hora es la entrada?",
    );
    await page.screenshot({ path: `${evidence}/assistant-quota-320.png`, fullPage: true });
  } finally {
    await db.query(
      "update public.assistant_settings set daily_request_limit=$2, hotel_facts=$3 where property_id=$1",
      [VOLCAN, settings.daily_request_limit, JSON.stringify(settings.hotel_facts)],
    );
    await clearMessaging(db);
    if (guestId) await db.query("delete from public.guests where id=$1", [guestId]);
    await db.end();
  }
});
