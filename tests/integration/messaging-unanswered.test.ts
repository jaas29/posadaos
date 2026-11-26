import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createMessagingService } from "@/modules/messaging";
import { createGuestService } from "@/modules/reservations";
import { adminDb, anonClient, LAGO, signedIn, USERS, VOLCAN } from "./helpers";
import { clearMessaging } from "./messaging-schema";

const db = adminDb();
let session: Awaited<ReturnType<typeof signedIn>>;
const service = () =>
  createMessagingService(session.client, session.actor, {
    guests: createGuestService(session.client, session.actor),
  });
async function thread(property = VOLCAN) {
  const { rows } = await db.query(
    "insert into public.message_threads(property_id,channel) values($1,'email') returning id",
    [property],
  );
  return rows[0].id as string;
}
async function message(
  threadId: string,
  direction: "inbound" | "outbound",
  event: string | null,
  recorded = "2026-11-07T12:00:00Z",
  id = crypto.randomUUID(),
) {
  await db.query(
    `insert into public.messages
    (id,property_id,thread_id,channel,direction,body,source_event_key,source_event_hash,
     delivery_state,sent_by,provider_occurred_at,recorded_at)
    select $1::uuid, t.property_id,t.id,t.channel,$3,'Ficción',$1::uuid::text,'fixture',
      case when $3='inbound' then 'received' else 'sent' end,
      case when $3='outbound' then $4::uuid else null end,$5,$6
    from public.message_threads t where t.id=$2`,
    [id, threadId, direction, session.actor.userId, event, recorded],
  );
}
async function page(limit = 100, offset = 0) {
  const result = await service().listThreadsAwaitingReplyPage({ limit, offset });
  expect(result.status, JSON.stringify(result)).toBe("ok");
  if (result.status !== "ok") throw new Error(JSON.stringify(result));
  return result.data;
}
beforeAll(async () => {
  session = await signedIn(USERS.reception);
});
beforeEach(async () => {
  await clearMessaging(db);
});
afterAll(async () => {
  await clearMessaging(db);
  await db.end();
});

describe("unanswered SQL selection at realistic volume", () => {
  it("counts and paginates >100 pending threads beyond 100 answered threads and >1000 busy messages", async () => {
    const quiet = await thread();
    await message(quiet, "inbound", "2026-01-01T00:00:00Z");
    // Newer answered conversations must never consume the pending page.
    await db.query(
      `with t as (
      insert into public.message_threads(property_id,channel,last_message_at)
      select $1,'email','2026-11-07T12:00:00Z' from generate_series(1,120) returning *
    ) insert into public.messages(property_id,thread_id,channel,direction,body,source_event_key,
       source_event_hash,delivery_state,sent_by,recorded_at)
    select t.property_id,t.id,t.channel,'outbound','Ficción',gen_random_uuid()::text,'fixture',
      'sent',$2,'2026-11-07T12:00:00Z' from t`,
      [VOLCAN, session.actor.userId],
    );
    const busy = await thread();
    await db.query(
      `insert into public.messages(property_id,thread_id,channel,direction,body,
      source_event_key,source_event_hash,delivery_state,sent_by,recorded_at)
      select $1,$2,'email','outbound','Ficción',gen_random_uuid()::text,'fixture','sent',$3,
        '2026-11-07T12:00:00Z'::timestamptz + n * interval '1 second'
      from generate_series(1,1101) n`,
      [VOLCAN, busy, session.actor.userId],
    );
    for (let i = 0; i < 105; i++) await message(await thread(), "inbound", "2026-11-06T00:00:00Z");
    const first = await page();
    expect(first.total).toBe(106);
    expect(first.threads).toHaveLength(100);
    expect(first.hasMore).toBe(true);
    const last = await page(100, 100);
    expect(last.threads).toHaveLength(6);
    expect(last.threads.at(-1)?.id).toBe(quiet);
    expect(new Set([...first.threads, ...last.threads].map((t) => t.id)).size).toBe(106);
    expect(last.hasMore).toBe(false);
    expect(await page(100, 106)).toMatchObject({ total: 106, threads: [], hasMore: false });
    expect((await service().listThreadsAwaitingReply()).status).toBe("ok");
    await message(quiet, "outbound", "2026-11-08T00:00:00Z");
    expect((await page()).total).toBe(105);
    await message(quiet, "inbound", "2026-11-09T00:00:00Z");
    expect((await page()).threads[0]?.id).toBe(quiet);
  });

  it("returns totals and deep pages beyond PostgREST max_rows even with >1000 pending threads", async () => {
    await db.query(
      `with t as (
      insert into public.message_threads(property_id,channel)
      select $1,'email' from generate_series(1,1105) returning *
    ) insert into public.messages(property_id,thread_id,channel,direction,body,source_event_key,
      source_event_hash,delivery_state,recorded_at)
      select t.property_id,t.id,t.channel,'inbound','Ficción',gen_random_uuid()::text,
        'fixture','received','2026-11-01T00:00:00Z' from t`,
      [VOLCAN],
    );
    const last = await page(100, 1100);
    expect(last).toMatchObject({ total: 1105, hasMore: false });
    expect(last.threads).toHaveLength(5);
    expect((await page()).threads).toHaveLength(100);
  });

  it("orders by event time, recorded fallback and stable UUID at ties; late history cannot reopen", async () => {
    const id = await thread();
    await message(id, "inbound", "2026-11-01T00:00:00Z", "2026-11-10T00:00:00Z");
    await message(id, "outbound", null, "2026-11-02T00:00:00Z");
    expect((await page()).total).toBe(0);
    await message(
      id,
      "inbound",
      "2026-11-02T00:00:00Z",
      "2026-11-11T00:00:00Z",
      "66000000-0000-4000-8000-000000000001",
    );
    expect((await page()).total).toBe(1);
    await message(
      id,
      "outbound",
      "2026-11-02T00:00:00Z",
      "2026-11-11T00:00:00Z",
      "66000000-0000-4000-8000-000000000002",
    );
    expect((await page()).total).toBe(0);
    await message(
      id,
      "inbound",
      "2026-11-02T00:00:00Z",
      "2026-11-11T00:00:00Z",
      "66000000-0000-4000-8000-000000000003",
    );
    expect((await page()).threads.map((t) => t.id)).toEqual([id]);
    await thread(); // Empty threads have no outstanding reply.
    expect((await page()).total).toBe(1);
  });

  it("retains draft and guest links, filters channel and scopes counts/pages by property", async () => {
    const id = await thread();
    await message(id, "inbound", null);
    await message(await thread(LAGO), "inbound", null);
    expect((await page()).threads.map((t) => t.id)).toEqual([id]);
    const created = await service().saveDraft({
      threadId: id,
      idempotencyKey: crypto.randomUUID(),
      body: "Borrador ficticio",
    });
    expect(created.status).toBe("ok");
    const guest = await createGuestService(session.client, session.actor).createGuest({
      idempotencyKey: crypto.randomUUID(),
      fullName: "Ana Inbox Ficticia",
    });
    expect(guest.status).toBe("ok");
    if (guest.status !== "ok") throw new Error(JSON.stringify(guest));
    expect(
      await service().linkThread({
        idempotencyKey: crypto.randomUUID(),
        threadId: id,
        guestId: guest.data.guestId,
        expectedRevision: 1,
      }),
    ).toMatchObject({ status: "ok" });
    expect((await page()).threads[0]).toMatchObject({
      hasDraft: true,
      guestId: guest.data.guestId,
      guest: { state: "linked", fullName: "Ana Inbox Ficticia" },
    });
    const filtered = await service().listThreadsAwaitingReplyPage({ channel: "whatsapp" });
    expect(filtered).toMatchObject({ status: "ok", data: { total: 0, threads: [] } });
    const other = await signedIn(USERS.otherReception);
    expect(
      await other.client.rpc("read_unanswered_threads", { p_property_id: VOLCAN }),
    ).toMatchObject({ error: { code: "PT403" } });
    expect(
      await anonClient().rpc("read_unanswered_threads", { p_property_id: VOLCAN }),
    ).toMatchObject({ error: { code: "42501" } });
    expect(
      await session.client.rpc("read_unanswered_threads", { p_property_id: VOLCAN, p_limit: 101 }),
    ).toMatchObject({ error: { code: "PT422" } });
    // Authenticated session remains valid but membership is revoked: SQL must deny it.
    const connection = await db.connect();
    try {
      await connection.query("begin");
      await connection.query(
        "update public.memberships set active=false where user_id=$1 and property_id=$2",
        [session.actor.userId, VOLCAN],
      );
      await connection.query("set local role authenticated");
      await connection.query("select set_config('request.jwt.claim.sub',$1,true)", [
        session.actor.userId,
      ]);
      await expect(
        connection.query("select public.read_unanswered_threads($1)", [VOLCAN]),
      ).rejects.toMatchObject({ code: "PT403" });
    } finally {
      await connection.query("rollback");
      connection.release();
    }
  });
});
