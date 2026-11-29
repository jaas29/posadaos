import { randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  createChannelService,
  createPostgresChannelRepository,
  hashNormalized,
} from "@/modules/channels";
import { ONLINE_BATCH_SIZE, runOnlineTick } from "@/workers/online";
import { deferred } from "../fixtures/online-worker";
import { assertLocal, LAGO, signedIn, USERS, VOLCAN } from "./helpers";

let db: pg.Pool;
let runtime: pg.Pool;
let second: pg.Pool;

beforeAll(async () => {
  const url = process.env.POSADA_LOCAL_DB_URL!;
  assertLocal(url);
  db = new pg.Pool({ connectionString: url, max: 4 });
  await db.query("truncate public.channel_jobs restart identity cascade");
  await db.query(
    "update private.online_worker set token = null, lease_expires_at = null, last_success_at = null, last_tick_at = null",
  );
  const password = randomBytes(24).toString("hex");
  await db.query(`alter role posada_runtime login password '${password}'`);
  const runtimeUrl = new URL(url);
  runtimeUrl.username = "posada_runtime";
  runtimeUrl.password = password;
  runtime = new pg.Pool({ connectionString: runtimeUrl.href, max: 2 });
  second = new pg.Pool({ connectionString: runtimeUrl.href, max: 2 });
});

afterAll(async () => {
  await Promise.all([runtime?.end(), second?.end()]);
  await db?.query("alter role posada_runtime nologin password null");
  await db?.query("truncate public.channel_jobs restart identity cascade");
  await db?.query(
    "update private.online_worker set token = null, lease_expires_at = null, last_success_at = null, last_tick_at = null",
  );
  await db?.end();
});

it("claims at most one batch under the restricted role and skips an overlapping invocation", async () => {
  const service = createChannelService({ repository: createPostgresChannelRepository(db) });
  for (let index = 0; index <= ONLINE_BATCH_SIZE; index += 1) {
    const normalized = { fixture: index };
    const result = await service.ingestInbound({
      provider: "online-test",
      accountRef: "ficcional",
      propertyId: VOLCAN,
      kind: "fixture.unhandled",
      providerEventId: `online-${index}`,
      payloadVersion: 1,
      payloadHash: hashNormalized(normalized),
      normalized,
      correlationId: `online-${index}`,
      receivedAt: new Date(),
    });
    expect(result.status).toBe("ok");
  }
  const claimed = deferred<void>();
  const proceed = deferred<void>();
  const inFlight = runOnlineTick(
    async () => ({
      query: async (sql, values) => {
        if (sql.includes("public.channel_claim")) {
          claimed.resolve();
          await proceed.promise;
        }
        return runtime.query(sql, values);
      },
      connect: () => runtime.connect(),
    }),
    1,
  );
  await Promise.race([
    claimed.promise,
    inFlight.then((result) => {
      throw new Error(`Expected active claim, got ${result.status}`);
    }),
  ]);
  try {
    expect(
      await runOnlineTick(
        async () => ({
          query: (sql, values) => second.query(sql, values),
          connect: () => second.connect(),
        }),
        2,
      ),
    ).toEqual({ status: "busy" });
  } finally {
    proceed.resolve();
  }
  expect(await inFlight).toEqual({ status: "ok", claimed: ONLINE_BATCH_SIZE });
  expect(
    await runOnlineTick(
      async () => ({
        query: (sql, values) => second.query(sql, values),
        connect: () => second.connect(),
      }),
      1,
    ),
  ).toEqual({ status: "busy" });
  const owner = await signedIn(USERS.owner);
  const status = await owner.client.rpc("online_worker_status", { p_property_id: VOLCAN });
  expect(status.error).toBeNull();
  expect(status.data).toMatchObject({
    last_success_at: expect.any(String),
    backlog: 1,
    attention: ONLINE_BATCH_SIZE,
  });
  const reception = await signedIn(USERS.reception);
  const denied = await reception.client.rpc("online_worker_status", { p_property_id: VOLCAN });
  expect(denied.error?.code).toBe("42501");
  const other = await owner.client.rpc("online_worker_status", { p_property_id: LAGO });
  expect(other.error?.code).toBe("42501");
});
