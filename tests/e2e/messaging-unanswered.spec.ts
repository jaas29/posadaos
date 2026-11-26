import { expect, test } from "@playwright/test";
import { adminDb, signedIn, USERS, VOLCAN } from "../integration/helpers";
import { clearMessaging } from "../integration/messaging-schema";

test("staff pages all unanswered threads without fetching history or sending", async ({ page }) => {
  const db = adminDb();
  try {
    await clearMessaging(db);
    const session = await signedIn(USERS.reception);
    await db.query(
      `with t as (
      insert into public.message_threads(property_id,channel,subject)
      select $1,'email','Pendiente ficticio ' || n from generate_series(1,106) n returning *
    ) insert into public.messages(property_id,thread_id,channel,direction,body,source_event_key,
       source_event_hash,delivery_state,recorded_at)
    select t.property_id,t.id,t.channel,'inbound','Consulta ficticia',gen_random_uuid()::text,
      'fixture','received','2026-11-01T12:00:00Z' from t`,
      [VOLCAN],
    );
    await page.goto("/ingresar");
    await page.getByLabel("Correo electrónico").fill(USERS.reception);
    await page.getByLabel("Contraseña").fill("Demo-Posada-2026");
    await page.getByRole("button", { name: "Ingresar" }).click();
    await expect(page).toHaveURL(/\/hoy/);
    await page.goto("/mensajes");
    await page.getByLabel("Sin responder", { exact: true }).check();
    await page.getByRole("button", { name: "Filtrar", exact: true }).click();
    await expect(page.getByLabel("Conversaciones sin responder", { exact: true })).toContainText(
      "106 conversaciones sin responder",
    );
    await expect(page.locator("tbody tr")).toHaveCount(50);
    const firstIds = await page
      .locator("tbody tr")
      .evaluateAll((rows) => rows.map((r) => r.getAttribute("data-thread")));
    await page.getByRole("link", { name: "Siguiente", exact: true }).click();
    await expect(page.locator("tbody tr")).toHaveCount(50);
    await expect(page).toHaveURL(/desde=50/);
    await expect(page.locator("tbody tr").first()).not.toHaveAttribute("data-thread", firstIds[0]!);
    const secondIds = await page
      .locator("tbody tr")
      .evaluateAll((rows) => rows.map((r) => r.getAttribute("data-thread")));
    expect(new Set([...firstIds, ...secondIds]).size).toBe(100);
    await page.getByRole("link", { name: "Siguiente", exact: true }).click();
    await expect(page.locator("tbody tr")).toHaveCount(6);
    await expect(page.getByRole("link", { name: "Siguiente", exact: true })).toHaveCount(0);
    const target = await page.locator("tbody tr").first().getAttribute("data-thread");
    // Fixture a staff reply directly; no provider network or real send.
    await db.query(
      `insert into public.messages(property_id,thread_id,channel,direction,body,
      source_event_key,source_event_hash,delivery_state,sent_by,recorded_at)
      values($1,$2,'email','outbound','Respuesta ficticia',gen_random_uuid()::text,
        'fixture','sent',$3,'2026-11-02T12:00:00Z')`,
      [VOLCAN, target, session.actor.userId],
    );
    await page.reload();
    await expect(page.getByLabel("Conversaciones sin responder", { exact: true })).toContainText(
      "105 conversaciones sin responder",
    );
    await expect(page.locator(`tr[data-thread="${target}"]`)).toHaveCount(0);
    const counts = await db.query("select count(*)::int as n from public.message_send_attempts");
    expect(counts.rows[0].n).toBe(0);
    // A real failed read must not masquerade as a clean inbox.
    await db.query(
      "revoke execute on function public.read_unanswered_threads(uuid,integer,integer,text) from authenticated",
    );
    try {
      await page.reload();
      await expect(
        page.getByText("No se pudieron cargar las conversaciones", { exact: true }),
      ).toBeVisible();
      await expect(
        page.getByText("Sin conversaciones pendientes en esta página", { exact: true }),
      ).toHaveCount(0);
      await expect(page.getByLabel("Conversaciones sin responder", { exact: true })).toHaveCount(0);
    } finally {
      await db.query(
        "grant execute on function public.read_unanswered_threads(uuid,integer,integer,text) to authenticated",
      );
    }
  } finally {
    await clearMessaging(db);
    await db.end();
  }
});
