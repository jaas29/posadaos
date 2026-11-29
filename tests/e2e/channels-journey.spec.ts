// P14/P15 browser journey: the OTA channel status pages without provider access. Fictional
// data only. The app runs without POSADA_BOOKING_*/POSADA_EXPEDIA_* (no credentials), so both
// providers must show the Spanish needs-access state; parked work, a retained overbooking
// conflict and the operator retry/resume controls are exercised against the real database.
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { addDays, localToday } from "../../src/contracts/dates";
import { USERS, VOLCAN, assertLocal } from "../integration/helpers";

const PASSWORD = "Demo-Posada-2026";
const RATE_PLAN = "60000000-0000-4000-8000-0000000000e2";
const STD = "20000000-0000-4000-8000-000000000001";
const day = (n: number) => addDays(localToday("America/Costa_Rica"), n);

async function signIn(page: Page, email: string) {
  await page.goto("/ingresar");
  await page.getByLabel("Correo electrónico").fill(email);
  await page.getByLabel("Contraseña").fill(PASSWORD);
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page).toHaveURL(/\/hoy/);
}

let db: pg.Client;

test.beforeAll(async () => {
  const url = process.env.POSADA_LOCAL_DB_URL!;
  assertLocal(url);
  db = new pg.Client({ connectionString: url });
  await db.connect();
  await db.query(`delete from public.channel_job_events where job_id in
    (select id from public.channel_jobs where provider = 'booking')`);
  await db.query(`delete from public.channel_jobs where provider = 'booking'`);
  await db.query(`delete from public.ota_ari_state where provider = 'booking'`);
  await db.query(`delete from public.ota_reservation_conflicts where provider = 'booking'`);
  await db.query(`delete from public.ota_product_mappings where provider = 'booking'`);
  await db.query(
    `insert into public.rate_plans (id, property_id, code, name, currency, charges_status, stay_length_basis)
     values ($1, $2, 'E2EOTA', 'Tarifa OTA e2e (ficticia)', 'USD', 'configured', 'arrival_night')
     on conflict (id) do nothing`,
    [RATE_PLAN, VOLCAN],
  );
  await db.query(
    `update public.ota_channel_settings set ari_window_days = 14 where property_id = $1`,
    [VOLCAN],
  );
  await db.query(
    `insert into public.ota_product_mappings (property_id, provider, room_type_id, rate_plan_id, external_room_id, external_rate_id)
     values ($1, 'booking', $2, $3, 'E2E-STD', 'E2E-BAR')`,
    [VOLCAN, STD, RATE_PLAN],
  );
  // Worker-equivalent steps without any provider runtime: plan, then park as unconfigured.
  await db.query(`select public.ota_ari_plan($1)`, [VOLCAN]);
  const { rows } = await db.query<{
    c: { job: { id: string; provider: string }; lease_token: string };
  }>(`select c from public.channel_claim('e2e-ota', 30000, 100) c`);
  for (const { c } of rows) {
    const parked = c.job.provider === "booking";
    await db.query(`select public.channel_finish($1, $2, $3::jsonb)`, [
      c.job.id,
      c.lease_token,
      JSON.stringify(
        parked
          ? {
              state: "parked",
              park_reason: "provider_unconfigured",
              error_code: "provider_unconfigured",
              error_message:
                "El proveedor o la cuenta no está configurado; el trabajo queda en pausa sin consumir intentos.",
            }
          : { state: "released" },
      ),
    ]);
  }
  // A provider booking that could not be applied (no capacity): retained as an open conflict.
  await db.query(
    `insert into public.ota_reservation_conflicts (property_id, provider, external_reservation_id, kind, external_version, event)
     values ($1, 'booking', 'BK-E2E-1', 'overbooking', 1, $2::jsonb)`,
    [
      VOLCAN,
      JSON.stringify({
        externalReservationId: "BK-E2E-1",
        version: 1,
        status: "new",
        guest: { fullName: "Huésped E2E Ficticio" },
        rooms: [
          {
            externalRoomId: "SIN-MAPEO",
            arrival: day(30),
            departure: day(32),
            adults: 2,
            children: 0,
          },
        ],
      }),
    ],
  );
});

test.afterAll(async () => {
  await db.end();
});

test.describe.configure({ mode: "serial" });

test("reception does not see the channel pages", async ({ page }) => {
  await signIn(page, USERS.reception);
  await expect(
    page.getByRole("navigation", { name: "Principal" }).getByRole("link", { name: "Canales" }),
  ).toHaveCount(0);
  await page.goto("/canales/booking");
  await expect(page.getByTestId("channels-denied")).toContainText("permiso de integraciones");
});

test("owner sees needs-access, parked work, conflicts and uses retry/resume", async ({ page }) => {
  await signIn(page, USERS.owner);
  await page
    .getByRole("navigation", { name: "Principal" })
    .getByRole("link", { name: "Canales" })
    .click();
  await expect(page.getByRole("heading", { name: "Canales de venta" })).toBeVisible();
  const worker = page.getByTestId("online-worker");
  await expect(worker).toContainText("Último lote completado");
  await expect(worker).toContainText("Trabajos en cola o en curso");
  for (const provider of ["booking", "expedia"]) {
    await expect(page.getByTestId(`channel-card-${provider}`)).toContainText("Pendiente de acceso");
  }
  await expect(page.getByTestId("channel-card-booking")).toContainText("pausó la incorporación");
  await expect(page.getByTestId("channel-card-expedia")).toContainText(
    "no acepta conexiones API directas",
  );

  await page.getByRole("link", { name: "Ver estado de Booking.com" }).click();
  await expect(page.getByTestId("access-badge")).toHaveAttribute("data-needs-access", "si");
  await expect(page.getByTestId("runtime-state")).toHaveAttribute("data-state", "unconfigured");
  await expect(page.getByTestId("runtime-state")).toContainText("needs-access");
  await expect(page.getByTestId("account-ref")).toContainText("demo-volcan-booking");
  await expect(page.getByTestId("last-plan")).not.toHaveText("Nunca");
  await expect(page.getByTestId("last-published")).toHaveText("Nunca");
  await expect(page.getByTestId("job-counts").locator('[data-state="parked"]')).toHaveAttribute(
    "data-count",
    "3",
  );
  await expect(page.getByTestId("attention-job")).toHaveCount(3);
  await expect(page.getByTestId("mapping-list")).toContainText("E2E-STD");

  // Conflict retained and explained; retry keeps it open (still unmapped), dismiss closes it.
  const conflict = page.getByTestId("conflict");
  await expect(conflict).toHaveAttribute("data-kind", "overbooking");
  await expect(conflict).toContainText("BK-E2E-1");
  await expect(conflict).toContainText("Sobreventa");
  await conflict.getByLabel("Motivo").fill("Reintento sin cambios");
  await conflict.getByRole("button", { name: "Reintentar aplicar" }).click();
  await expect(page.getByTestId("channel-result")).toContainText("El conflicto continúa");
  await expect(page.getByTestId("conflict")).toHaveAttribute("data-kind", "unmapped_product");

  // Operator retry of one parked job (goes back to the queue; no adapter => it will park again).
  const first = page.getByTestId("attention-job").first();
  await first.getByLabel("Motivo").fill("Prueba de reintento");
  await first.getByRole("button", { name: "Reintentar" }).click();
  await expect(page.getByTestId("channel-result")).toContainText("Trabajo puesto de nuevo en cola");
  await expect(page.getByTestId("job-counts").locator('[data-state="pending"]')).toHaveAttribute(
    "data-count",
    "1",
  );

  // Resume all parked work for the account.
  await page.getByTestId("resume-form").getByLabel("Motivo").fill("Reanudar después de revisar");
  await page.getByRole("button", { name: /Reanudar trabajos en pausa/ }).click();
  await expect(page.getByTestId("channel-result")).toContainText("Trabajos en pausa reanudados");
  await expect(page.getByTestId("job-counts").locator('[data-state="parked"]')).toHaveAttribute(
    "data-count",
    "0",
  );

  await page
    .getByTestId("conflict")
    .getByLabel("Motivo")
    .fill("Reserva atendida por teléfono (ficticio)");
  await page.getByTestId("conflict").getByRole("button", { name: "Descartar" }).click();
  await expect(page.getByTestId("channel-result")).toContainText("Conflicto descartado");
  await expect(page.getByTestId("conflicts-empty")).toBeVisible();

  // Expedia page: same needs-access state, no account work yet.
  await page.goto("/canales/expedia");
  await expect(page.getByTestId("access-badge")).toHaveAttribute("data-needs-access", "si");
  await expect(page.getByTestId("runtime-state")).toContainText("Pendiente de acceso");
  await expect(page.getByTestId("mappings-empty")).toBeVisible();
});
