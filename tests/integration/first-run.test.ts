import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { closeLocalChannelPool } from "@/platform/local-db";
import { adminDb, anonClient } from "./helpers";

vi.mock("server-only", () => ({}));

import { createFirstRun, SETUP_TOKEN_REQUIRED } from "@/modules/property/first-run";

const blankInstall = process.env.POSADA_TEST_FIRST_RUN === "1";
const token = "token-ficticio-pruebas-instalacion";
const password = "Clave-Ficticia-2026";
const slug = "demo-primera-configuracion";
const email = "propietaria-inicial@demo-volcan.test";
const ownerName = "Propietaria de prueba";

function form(overrides: Record<string, string> = {}) {
  const data = new FormData();
  for (const [field, value] of Object.entries({
    token,
    email,
    password,
    display_name: ownerName,
    name: "Hotel Demo Volcán",
    slug,
    timezone: "America/Costa_Rica",
    currency: "CRC",
    scale: "2",
    check_in: "16:00",
    check_out: "10:30",
    ...overrides,
  })) {
    data.set(field, value);
  }
  return data;
}

describe("first-run database access", () => {
  it("reports availability to anonymous visitors, without granting write access", async () => {
    const client = anonClient();
    // After a local reset, PostgREST can still be reconnecting to PostgreSQL.
    const { data, error } = await vi.waitFor(
      async () => {
        const result = await client.rpc("first_run_available");
        if (result.error?.code === "PGRST001") throw new Error(result.error.message);
        return result;
      },
      { timeout: 15_000, interval: 250 },
    );
    expect(error).toBeNull();
    expect(data).toBe(blankInstall);

    const db = adminDb();
    try {
      const { rows } = await db.query(`
        select role, has_function_privilege(role, 'private.first_run_create(jsonb)', 'execute') allowed
          from unnest(array['anon', 'authenticated', 'service_role', 'posada_runtime']) role
          order by role`);
      expect(rows).toEqual([
        { role: "anon", allowed: false },
        { role: "authenticated", allowed: false },
        { role: "posada_runtime", allowed: true },
        { role: "service_role", allowed: false },
      ]);
    } finally {
      await db.end();
    }
  });
});

describe.skipIf(!blankInstall)("first-run setup on an empty installation", () => {
  let db: ReturnType<typeof adminDb>;

  beforeAll(async () => {
    // adminDb() refuses any non-local database; the emptiness check below refuses a seeded one.
    db = adminDb();
    const { rows } = await db.query(
      "select public.first_run_available() available, exists (select 1 from auth.users) has_users",
    );
    expect(rows[0]).toEqual({ available: true, has_users: false });
    vi.stubEnv("POSADA_SETUP_TOKEN", token);
  });

  async function removeTestSetup(clearCompletion: boolean) {
    const client = await db.connect();
    try {
      await client.query("begin");
      await client.query(
        "delete from public.audit_events where property_id in (select id from public.properties where slug = $1)",
        [slug],
      );
      await client.query(
        "delete from public.finance_currencies where property_id in (select id from public.properties where slug = $1)",
        [slug],
      );
      await client.query("delete from public.properties where slug = $1", [slug]);
      await client.query("delete from auth.users where email = $1", [email]);
      if (clearCompletion) await client.query("delete from private.first_run_completion");
      await client.query("commit");
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      client.release();
    }
  }

  afterEach(() => removeTestSetup(true));

  afterAll(async () => {
    vi.unstubAllEnvs();
    await closeLocalChannelPool();
    await db?.end();
  });

  it("creates the owner and property in one operation and refuses a second attempt", async () => {
    expect(await createFirstRun(form())).toEqual({ status: "created" });
    expect(await createFirstRun(form())).toEqual({ status: "closed" });

    const client = anonClient();
    const signedIn = await client.auth.signInWithPassword({ email, password });
    expect(signedIn.error).toBeNull();
    const { rows } = await db.query(`
      select p.slug, p.name, p.timezone, p.default_currency, p.check_in_time::text,
        p.check_out_time::text, m.role, m.display_name, m.user_id, m.active, f.minor_unit_scale
      from public.properties p join public.memberships m on p.id = m.property_id
      join public.finance_currencies f on f.property_id = p.id and f.currency = p.default_currency`);
    expect(rows).toEqual([
      {
        slug,
        name: "Hotel Demo Volcán",
        timezone: "America/Costa_Rica",
        default_currency: "CRC",
        check_in_time: "16:00:00",
        check_out_time: "10:30:00",
        role: "owner",
        display_name: ownerName,
        user_id: signedIn.data.user?.id,
        active: true,
        minor_unit_scale: 2,
      },
    ]);
    expect((await anonClient().rpc("first_run_available")).data).toBe(false);
  });

  it("provisions exactly one owner when two requests arrive concurrently", async () => {
    const results = await Promise.all([createFirstRun(form()), createFirstRun(form())]);
    expect(results.map(({ status }) => status).sort()).toEqual(["closed", "created"]);
    const { rows } = await db.query(`
      select (select count(*)::int from auth.users) users,
        (select count(*)::int from public.properties) properties,
        (select count(*)::int from public.memberships) memberships`);
    expect(rows[0]).toEqual({ users: 1, properties: 1, memberships: 1 });
  });

  it("refuses a property that already exists without any memberships", async () => {
    await db.query(
      "insert into public.properties (slug, name, timezone, default_currency) values ($1, $2, $3, $4)",
      [slug, "Hotel Demo Volcán", "America/Costa_Rica", "CRC"],
    );
    expect(await createFirstRun(form())).toEqual({ status: "closed" });
    expect((await anonClient().rpc("first_run_available")).data).toBe(false);
  });

  it("stays closed if the property is later deleted", async () => {
    expect(await createFirstRun(form())).toEqual({ status: "created" });
    await removeTestSetup(false);
    expect((await anonClient().rpc("first_run_available")).data).toBe(false);
    expect(await createFirstRun(form())).toEqual({ status: "closed" });
  });

  it("refuses to claim an existing Auth account and rolls back the setup marker", async () => {
    await db.query("insert into auth.users (id, email) values (gen_random_uuid(), $1)", [email]);
    expect(await createFirstRun(form())).toEqual({
      status: "error",
      message: "Ya existe una cuenta con ese correo. Use otro correo para crear el propietario.",
    });
    expect((await anonClient().rpc("first_run_available")).data).toBe(true);
  });

  it("refuses wrong or missing submitted tokens and an unset server token", async () => {
    const incorrectToken = { status: "error", message: "El token de configuración es incorrecto." };
    expect(await createFirstRun(form({ token: "incorrecto" }))).toEqual(incorrectToken);
    const missing = form();
    missing.delete("token");
    expect(await createFirstRun(missing)).toEqual(incorrectToken);
    vi.stubEnv("POSADA_SETUP_TOKEN", "");
    try {
      expect(await createFirstRun(form())).toEqual({
        status: "error",
        message: SETUP_TOKEN_REQUIRED,
      });
    } finally {
      vi.stubEnv("POSADA_SETUP_TOKEN", token);
    }
    expect((await anonClient().rpc("first_run_available")).data).toBe(true);
  });

  it("returns Spanish validation errors from both the server and database", async () => {
    expect(await createFirstRun(form({ password: "corta" }))).toEqual({
      status: "error",
      message: "La contraseña debe tener al menos 12 caracteres y como máximo 72 bytes.",
    });
    expect(await createFirstRun(form({ timezone: "America/No_Existe" }))).toEqual({
      status: "error",
      message: "Ingrese una zona horaria IANA válida, como America/Costa_Rica.",
    });
    expect((await anonClient().rpc("first_run_available")).data).toBe(true);
  });
});
