// Fictional loopback DB only. An isolated LOGIN exercises the hosted grants without
// disabling any TLS check in the production connection factory.
import pg from "pg";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { once } from "node:events";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createImportService } from "@/modules/migration";
import { createStagingStorage } from "@/modules/migration/storage";
import { readEmailConfig, receiveInboundEmail, signPayload } from "@/modules/email";
import { createPostgresChannelRepository } from "@/modules/channels";
import { createChannelWorker } from "@/workers/channel-worker";
import { workerWiring } from "@/workers/wiring";
import { adminDb, LAGO, newKey, signedIn, USERS, VOLCAN } from "./helpers";
import { standardRows, workbookFromRows } from "../fixtures/cloudbeds-xlsx";
let db: pg.Pool;
let runtime: pg.Pool;
let runtimeTestUrl: string;
beforeAll(async () => {
  db = adminDb();
  const password = crypto.randomUUID();
  // A synthetic credential in this disposable DB only; never printed or committed.
  await db.query(`alter role posada_runtime login password '${password}'`);
  const url = new URL(process.env.POSADA_LOCAL_DB_URL!);
  url.username = "posada_runtime";
  url.password = password;
  runtimeTestUrl = url.href;
  runtime = new pg.Pool({ connectionString: runtimeTestUrl, max: 2 });
});
afterAll(async () => {
  await runtime.end();
  await db.query("alter role posada_runtime nologin password null");
  await db.end();
});

describe("private durable uploads through independent public service instances", () => {
  it("uploads, previews, applies and replays after deleting bytes across separate sessions", async () => {
    const a = await signedIn(USERS.owner);
    const upload = await createImportService(a.client, a.actor).stage(
      "ficticio.xlsx",
      workbookFromRows(standardRows("2035-08-01", newKey("durable"))),
    );
    expect(upload.status).toBe("ok");
    if (upload.status !== "ok") return;
    const token = upload.data.token;
    const b = await signedIn(USERS.owner);
    const service = createImportService(b.client, b.actor);
    const options = { currency: null, categoryMap: {} };
    expect((await service.preview(token, options)).status).toBe("ok");
    const stranger = await signedIn(USERS.reception);
    expect(
      (await createImportService(stranger.client, stranger.actor).preview(token, options)).status,
    ).toBe("denied");
    await expect(
      createStagingStorage(b.client, LAGO, b.actor.userId).read(token),
    ).rejects.toThrow();
    // Another authorized uploader in the same property still cannot read/delete it.
    const membership = (
      await db.query("select id from public.memberships where user_id=$1 and property_id=$2", [
        stranger.actor.userId,
        VOLCAN,
      ])
    ).rows[0].id;
    await db.query(
      "insert into public.membership_grants(membership_id,permission) values ($1,'migration.execute') on conflict do nothing",
      [membership],
    );
    try {
      const storage = createStagingStorage(stranger.client, VOLCAN, stranger.actor.userId);
      expect(await storage.read(token)).toBeNull();
      await storage.discard(token);
      expect(
        await createStagingStorage(b.client, VOLCAN, b.actor.userId).read(token),
      ).not.toBeNull();
    } finally {
      await db.query(
        "delete from public.membership_grants where membership_id=$1 and permission='migration.execute'",
        [membership],
      );
    }
    const key = newKey("durable-apply");
    const cleanupFailureClient = new Proxy(b.client, {
      get(target, prop, receiver) {
        if (prop !== "rpc") return Reflect.get(target, prop, receiver);
        return (name: string, args: { p_action?: string }) => {
          if (name === "import_upload" && args.p_action === "discard")
            return Promise.resolve({ data: null, error: { code: "test_storage_failure" } });
          return Reflect.apply(target.rpc, target, [name, args]);
        };
      },
    });
    const applied = await createImportService(cleanupFailureClient, b.actor).apply(
      token,
      options,
      key,
    );
    expect(applied.status, JSON.stringify(applied)).toBe("ok");
    // Commit survived cleanup failure; fresh-session replay removes the remaining bytes.
    expect(await createStagingStorage(b.client, VOLCAN, b.actor.userId).read(token)).not.toBeNull();
    const c = await signedIn(USERS.owner);
    expect(await createImportService(c.client, c.actor).apply(token, options, key)).toMatchObject({
      status: "ok",
      data: { replayed: true },
    });
    expect(await createStagingStorage(c.client, VOLCAN, c.actor.userId).read(token)).toBeNull();
  });
  it("expires bytes and retains uploads when an apply fails before committing", async () => {
    const a = await signedIn(USERS.owner);
    const service = createImportService(a.client, a.actor);
    const upload = await service.stage(
      "ficticio.xlsx",
      workbookFromRows(standardRows("2035-09-01", newKey("expiry"))),
    );
    expect(upload.status).toBe("ok");
    if (upload.status !== "ok") return;
    const token = upload.data.token;
    expect(
      (await service.apply(token, { currency: "ZZZ", categoryMap: {} }, newKey("failed"))).status,
    ).toBe("validation");
    expect(await createStagingStorage(a.client, VOLCAN, a.actor.userId).read(token)).not.toBeNull();
    await db.query(
      "update private.import_uploads set expires_at = now() - interval '1 second' where token = $1",
      [token],
    );
    expect((await service.preview(token, { currency: null, categoryMap: {} })).status).toBe(
      "not_found",
    );
    expect(
      (await db.query("select count(*)::int n from private.import_uploads where token=$1", [token]))
        .rows[0].n,
    ).toBe(0);
  });
});

it("does not grant staff bypass or direct business writes to the infrastructure role", async () => {
  expect((await runtime.query("select current_user as r")).rows[0].r).toBe("posada_runtime");
  for (const table of [
    "guests",
    "memberships",
    "membership_grants",
    "financial_entries",
    "messages",
    "cloudbeds_reservations",
  ]) {
    await expect(runtime.query(`select * from public.${table}`)).rejects.toMatchObject({
      code: "42501",
    });
  }
  await expect(runtime.query("update public.memberships set active=false")).rejects.toMatchObject({
    code: "42501",
  });
  await expect(
    runtime.query("select public.property_staff_mutate($1,'provision','{}'::jsonb)", [VOLCAN]),
  ).rejects.toMatchObject({ code: "42501" });
  await expect(runtime.query("select public.property_staff($1)", [VOLCAN])).rejects.toMatchObject({
    code: "42501",
  });
  await expect(
    runtime.query("select public.channel_operator_retry($1,$2,1,'test reason')", [
      VOLCAN,
      crypto.randomUUID(),
    ]),
  ).rejects.toMatchObject({ code: "42501" });
  await expect(runtime.query("delete from public.reservations")).rejects.toMatchObject({
    code: "42501",
  });
  await expect(runtime.query("set role authenticated")).rejects.toMatchObject({ code: "42501" });
  await expect(runtime.query("select * from private.import_uploads")).rejects.toMatchObject({
    code: "42501",
  });
  const role = (
    await db.query(
      "select rolsuper, rolbypassrls, rolcreaterole from pg_roles where rolname='posada_runtime'",
    )
  ).rows[0];
  expect(role).toEqual({ rolsuper: false, rolbypassrls: false, rolcreaterole: false });
});

it("signed staging intake survives a killed handler after its business commit and duplicate replay", async () => {
  const account = process.env.POSADA_EMAIL_ACCOUNT_REF!;
  await db.query("truncate public.channel_jobs restart identity cascade");
  const config = readEmailConfig({
    POSADA_ENV_MODE: "staging",
    POSADA_EMAIL_MODE: "sandbox",
    POSADA_EMAIL_ACCOUNT_REF: account,
    POSADA_EMAIL_SMTP_HOST: "smtp.example.test",
    POSADA_EMAIL_SMTP_PORT: "587",
    POSADA_EMAIL_INBOUND_SECRET: "fictional-runtime-test-secret-32-characters",
  });
  expect(config.state).toBe("configured");
  if (config.state !== "configured") return;
  const eventId = newKey("runtime-event");
  const now = new Date();
  const timestamp = String(Math.floor(now.getTime() / 1000));
  const rawBody = JSON.stringify({
    event_id: eventId,
    property_id: LAGO, // An untrusted property claim must not override account routing.
    message_id: `${eventId}@example.test`,
    from: { address: "ficticia@example.test", name: "Persona ficticia" },
    to: ["hotel@example.test"],
    subject: "Prueba privada",
    text: "Mensaje ficticio de recuperación",
    occurred_at: now.toISOString(),
  });
  const receive = () =>
    receiveInboundEmail({
      config,
      pool: runtime,
      rawBody,
      timestamp,
      signature: signPayload(config.inboundSecret!, timestamp, rawBody),
      now,
    });
  expect(
    await receiveInboundEmail({
      config,
      pool: runtime,
      rawBody,
      timestamp,
      signature: "invalid",
      now,
    }),
  ).toMatchObject({ status: 401 });
  expect(
    await receiveInboundEmail({
      config: { ...config, accountRef: "not-configured" },
      pool: runtime,
      rawBody,
      timestamp,
      signature: signPayload(config.inboundSecret!, timestamp, rawBody),
      now,
    }),
  ).toMatchObject({ status: 503 });
  expect((await db.query("select count(*)::int n from public.channel_jobs")).rows[0].n).toBe(0);
  expect(await receive()).toMatchObject({ status: 202 });
  expect(
    (await db.query("select property_id from public.channel_jobs where account_ref=$1", [account]))
      .rows,
  ).toEqual([{ property_id: VOLCAN }]);
  const child = spawn(
    process.execPath,
    ["--import", "tsx", resolve("tests/integration/fixtures/runtime-crash-worker.ts")],
    {
      env: { ...process.env, RUNTIME_CRASH_ACCOUNT: account, RUNTIME_TEST_DB_URL: runtimeTestUrl },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let stderr = "";
  child.stderr.on("data", (chunk) => {
    stderr += String(chunk);
  });
  try {
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(
        () => reject(new Error(`Child failed to commit: ${stderr}`)),
        15000,
      );
      child.once("exit", () => {
        clearTimeout(timeout);
        reject(new Error(`Child exited: ${stderr}`));
      });
      child.stdout.on("data", (chunk) => {
        if (String(chunk).includes("business-committed")) {
          clearTimeout(timeout);
          resolve();
        }
      });
    });
  } finally {
    const exited = once(child, "exit");
    child.kill("SIGKILL");
    await exited;
  }
  await db.query(
    "update public.channel_jobs set lease_expires_at = now() - interval '1 second' where account_ref=$1 and state='leased'",
    [account],
  );
  const wiring = workerWiring({ email: config, sql: runtime });
  const worker = createChannelWorker({
    workerId: "runtime-restarted",
    repository: createPostgresChannelRepository(runtime),
    providers: wiring.providers,
    inboundHandlers: wiring.inboundHandlers,
  });
  expect((await worker.runOnce()).status).toBe("ok");
  expect(await receive()).toMatchObject({ status: 202, body: { replayed: true } });
  expect(
    (await db.query("select state from public.channel_jobs where account_ref=$1", [account])).rows,
  ).toEqual([{ state: "succeeded" }]);
  expect(
    (
      await db.query("select count(*)::int n from public.messages where external_message_id=$1", [
        `<${eventId}@example.test>`,
      ])
    ).rows[0].n,
  ).toBe(1);
}, 25000);

it("starts, runs one batch and gracefully terminates the actual Node worker process", async () => {
  await db.query("truncate public.channel_jobs restart identity cascade");
  const env = { ...process.env, POSADA_DEMO_MODE: "1" };
  const args = ["--import", "tsx", resolve("src/workers/main.ts")];
  const bounded = spawn(process.execPath, [...args, "--once"], {
    env,
    stdio: ["ignore", "pipe", "pipe"],
  });
  expect((await once(bounded, "exit"))[0]).toBe(0);
  const child = spawn(process.execPath, args, { env, stdio: ["ignore", "pipe", "pipe"] });
  try {
    await new Promise<void>((resolve, reject) => {
      const deadline = setTimeout(() => reject(new Error("Worker did not start")), 5000);
      child.once("exit", () => {
        clearTimeout(deadline);
        reject(new Error("Worker exited before startup"));
      });
      child.stdout.on("data", (chunk) => {
        if (String(chunk).includes("cola de canales")) {
          clearTimeout(deadline);
          resolve();
        }
      });
    });
    const exited = once(child, "exit");
    child.kill("SIGTERM");
    expect((await exited)[0]).toBe(0);
  } finally {
    if (child.exitCode === null) child.kill("SIGKILL");
  }
});
