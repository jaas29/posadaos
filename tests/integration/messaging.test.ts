// P10 real-database checks (slot 6, coordinator-approved proposal rehearsal of 95aea04).
// Exercises the public messaging service with real staff sessions and the proposed
// privileged intake seam with the local database owner. Fictional data only.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { addDays, localToday } from "@/contracts/dates";
import type { OperationResult } from "@/contracts/result";
import { getActor } from "@/modules/access";
import { createMessagingService } from "@/modules/messaging";
import { createGuestService } from "@/modules/reservations";
import {
  adminDb,
  anonClient,
  clearReservations,
  LAGO,
  newKey,
  signedIn,
  stay,
  TYPES,
  USERS,
  VOLCAN,
} from "./helpers";
import { clearMessaging, ensureMessagingSchema, ingest } from "./messaging-schema";

const db = adminDb();
type Session = Awaited<ReturnType<typeof signedIn>>;
let reception: Session;
let owner: Session;
let other: Session;
const LAGO_TYPE = "20000000-0000-4000-8000-000000000011";

const messaging = (s: Session) =>
  createMessagingService(s.client, s.actor, { guests: createGuestService(s.client, s.actor) });

function ok<T>(result: OperationResult<T>): T {
  expect(result.status, JSON.stringify(result)).toBe("ok");
  if (result.status !== "ok") throw new Error(JSON.stringify(result));
  return result.data;
}

async function booking(session: Session, name: string, typeId: string = TYPES.standard) {
  const arrival = addDays(localToday(session.actor.property.timezone), 30);
  const created = ok(
    await session.service.createReservation({
      idempotencyKey: newKey("msg-booking"),
      source: "direct",
      guest: { fullName: name, email: "huesped@example.test" },
      items: [stay(typeId, arrival, addDays(arrival, 2))],
    }),
  );
  return ok(await session.service.getReservation(created.reservationId));
}

async function pgError(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    const e = error as { code?: string; message?: string; detail?: string };
    return { code: e.code, message: e.message, detail: e.detail };
  }
  throw new Error("Se esperaba un error de la base de datos.");
}

async function countRows(table: string, where = "true", params: unknown[] = []) {
  const { rows } = await db.query<{ n: string }>(
    `select count(*) as n from public.${table} where ${where}`,
    params,
  );
  return Number(rows[0]!.n);
}

beforeAll(async () => {
  await ensureMessagingSchema(db);
  reception = await signedIn(USERS.reception);
  owner = await signedIn(USERS.owner);
  other = await signedIn(USERS.otherReception);
});
beforeEach(async () => {
  await clearMessaging(db);
  await clearReservations(db);
});
afterAll(async () => {
  await clearMessaging(db);
  await db.end();
});

describe("thread links and property isolation", () => {
  it("links a thread to a guest and their stay in the same property", async () => {
    const r = await booking(reception, "Ana Ficticia");
    const created = ok(
      await messaging(reception).createThread({
        idempotencyKey: newKey("thread"),
        channel: "email",
        guestId: r.guest.id,
        reservationId: r.id,
        subject: "Consulta de llegada",
      }),
    );
    const thread = ok(await messaging(reception).getThread(created.threadId));
    expect(thread).toMatchObject({
      channel: "email",
      guestId: r.guest.id,
      reservationId: r.id,
      externalConversationId: null,
      guest: { state: "linked", fullName: "Ana Ficticia" },
      stay: { reservationId: r.id, code: r.code },
      messages: [],
      draft: null,
    });
    const listed = ok(await messaging(owner).listThreads());
    expect(listed.map((t) => t.id)).toEqual([created.threadId]);
  });

  it("refuses guests/stays from another property and stays the guest is not part of", async () => {
    const mine = await booking(reception, "Ana Ficticia");
    const another = await booking(reception, "Bruno Ficticio");
    const lago = await booking(other, "Lucía Lago", LAGO_TYPE);
    const service = messaging(reception);
    const attempt = (guestId: string, reservationId?: string) =>
      service.createThread({
        idempotencyKey: newKey("bad"),
        channel: "whatsapp",
        guestId,
        reservationId,
      });

    expect(await attempt(lago.guest.id)).toMatchObject({
      status: "validation",
      code: "guest_invalid",
    });
    expect(await attempt(mine.guest.id, lago.id)).toMatchObject({
      status: "validation",
      code: "stay_invalid",
    });
    expect(await attempt(mine.guest.id, another.id)).toMatchObject({
      status: "validation",
      code: "stay_guest_mismatch",
    });
    expect(await countRows("message_threads")).toBe(0);

    // The trigger enforces the same invariant for any writer, not only messaging_mutate.
    const err = await pgError(
      db.query(
        `insert into public.message_threads (property_id, channel, guest_id, reservation_id)
         values ($1, 'email', $2, $3)`,
        [VOLCAN, mine.guest.id, another.id],
      ),
    );
    expect(err).toMatchObject({ code: "PT422", detail: "stay_guest_mismatch" });
  });

  it("never exposes a conversation to another property's staff", async () => {
    const r = await booking(reception, "Ana Ficticia");
    const { threadId } = ok(
      await messaging(reception).createThread({
        idempotencyKey: newKey("thread"),
        channel: "booking",
        guestId: r.guest.id,
      }),
    );
    ok(
      await messaging(reception).saveDraft({ idempotencyKey: newKey("d"), threadId, body: "Hola" }),
    );
    await ingest(db, {
      propertyId: VOLCAN,
      channel: "booking",
      eventKey: "evt-isolation-1",
      conversationId: "bk-shared-conv",
      body: "Mensaje del Volcán",
    });

    const lago = messaging(other);
    expect(ok(await lago.listThreads())).toEqual([]);
    expect(await lago.getThread(threadId)).toMatchObject({ status: "not_found" });
    expect(
      await lago.saveDraft({ idempotencyKey: newKey("x"), threadId, body: "intrusión" }),
    ).toMatchObject({ status: "not_found", code: "thread_not_found" });
    // Even calling the RPC with the other property's ID is refused before any lookup.
    const { error } = await other.client.rpc(
      "messaging_mutate" as never,
      {
        p_property_id: VOLCAN,
        p_action: "save_draft",
        p_idempotency_key: newKey("x"),
        p_payload: { thread_id: threadId, body: "intrusión" },
      } as never,
    );
    expect(error).toMatchObject({ code: "PT403" });
    // RLS: direct table reads return nothing for the other property's staff.
    for (const table of [
      "message_threads",
      "messages",
      "message_drafts",
      "message_send_attempts",
    ]) {
      const { data } = await (
        other.client as unknown as {
          from: (t: string) => { select: (c: string) => Promise<{ data: unknown[] }> };
        }
      )
        .from(table)
        .select("id");
      expect(data, table).toEqual([]);
    }
    // The same external conversation ID in another property is a separate conversation.
    const lagoEvent = await ingest(db, {
      propertyId: LAGO,
      channel: "booking",
      eventKey: "evt-isolation-1",
      conversationId: "bk-shared-conv",
      body: "Mensaje del Lago",
    });
    const lagoThreads = ok(await lago.listThreads());
    expect(lagoThreads.map((t) => t.id)).toEqual([lagoEvent.thread_id]);
    const lagoThread = ok(await lago.getThread(lagoEvent.thread_id));
    expect(lagoThread.messages.map((m) => m.body)).toEqual(["Mensaje del Lago"]);
    expect(ok(await messaging(reception).listThreads())).toHaveLength(2);
  });

  it("refuses anonymous callers and staff without messaging permissions", async () => {
    const anon = anonClient();
    const { error } = await anon.rpc(
      "messaging_mutate" as never,
      {
        p_property_id: VOLCAN,
        p_action: "create_thread",
        p_idempotency_key: newKey("anon"),
        p_payload: {},
      } as never,
    );
    expect(error).not.toBeNull();

    const r = await booking(reception, "Ana Ficticia");
    const { threadId } = ok(
      await messaging(reception).createThread({
        idempotencyKey: newKey("thread"),
        channel: "email",
        guestId: r.guest.id,
      }),
    );
    // Withdraw both messaging permissions from the reception role in this disposable DB.
    await db.query(
      `delete from public.role_permissions where role = 'reception' and permission in ('messages.view', 'messages.send')`,
    );
    try {
      const actor = await getActor(reception.client);
      if (actor.status !== "ok") throw new Error("sin actor");
      expect(actor.data.permissions.has("messages.view")).toBe(false);
      const denied = createMessagingService(reception.client, actor.data, {
        guests: createGuestService(reception.client, actor.data),
      });
      expect(await denied.listThreads()).toMatchObject({ status: "denied" });
      expect(await denied.getThread(threadId)).toMatchObject({ status: "denied" });
      // The database enforces the same boundary when the UI check is bypassed.
      const rls = await (
        reception.client as unknown as {
          from: (t: string) => { select: (c: string) => Promise<{ data: unknown[] }> };
        }
      )
        .from("message_threads")
        .select("id");
      expect(rls.data).toEqual([]);
      const { error: sendError } = await reception.client.rpc(
        "messaging_mutate" as never,
        {
          p_property_id: VOLCAN,
          p_action: "save_draft",
          p_idempotency_key: newKey("nope"),
          p_payload: { thread_id: threadId, body: "sin permiso" },
        } as never,
      );
      expect(sendError).toMatchObject({ code: "PT403" });
      // The owner keeps access.
      expect(ok(await messaging(owner).listThreads())).toHaveLength(1);
    } finally {
      await db.query(
        `insert into public.role_permissions (role, permission) values ('reception', 'messages.view'), ('reception', 'messages.send')
         on conflict do nothing`,
      );
    }
  });
});

describe("drafts and explicit send", () => {
  async function thread(channel: "email" | "whatsapp" = "whatsapp") {
    const r = await booking(reception, "Ana Ficticia");
    return ok(
      await messaging(reception).createThread({
        idempotencyKey: newKey("thread"),
        channel,
        guestId: r.guest.id,
        reservationId: r.id,
      }),
    ).threadId;
  }

  it("creates and edits a draft with revisions, replay and stale protection", async () => {
    const threadId = await thread();
    const service = messaging(reception);
    const key = newKey("draft");
    const first = ok(await service.saveDraft({ idempotencyKey: key, threadId, body: "Hola Ana" }));
    expect(first.revision).toBe(1);
    expect(
      ok(await service.saveDraft({ idempotencyKey: key, threadId, body: "Hola Ana" })),
    ).toEqual({
      ...first,
      replayed: true,
    });
    expect(
      await service.saveDraft({ idempotencyKey: key, threadId, body: "Otro texto" }),
    ).toMatchObject({ status: "conflict", code: "idempotency_key_reused" });

    const edited = ok(
      await messaging(owner).saveDraft({
        idempotencyKey: newKey("edit"),
        threadId,
        draftId: first.draftId,
        expectedRevision: 1,
        body: "Hola Ana, la esperamos el viernes.",
      }),
    );
    expect(edited).toMatchObject({ draftId: first.draftId, revision: 2 });
    expect(
      await service.saveDraft({
        idempotencyKey: newKey("stale"),
        threadId,
        draftId: first.draftId,
        expectedRevision: 1,
        body: "versión vieja",
      }),
    ).toMatchObject({ status: "conflict", code: "stale_revision" });

    const detail = ok(await service.getThread(threadId));
    expect(detail.draft).toMatchObject({
      id: first.draftId,
      revision: 2,
      body: "Hola Ana, la esperamos el viernes.",
    });
    expect(detail.messages).toEqual([]);
    expect(await countRows("messages")).toBe(0);

    ok(
      await service.discardDraft({
        idempotencyKey: newKey("discard"),
        draftId: first.draftId,
        expectedRevision: 2,
      }),
    );
    expect(ok(await service.getThread(threadId)).draft).toBeNull();
    expect(
      await service.sendAsUser({
        idempotencyKey: newKey("send"),
        draftId: first.draftId,
        expectedRevision: 3,
      }),
    ).toMatchObject({ status: "conflict" });
  });

  it("lets only one of two concurrent first drafts win (draft_exists for the other)", async () => {
    const threadId = await thread();
    const [a, b] = await Promise.all([
      messaging(reception).saveDraft({
        idempotencyKey: newKey("race-a"),
        threadId,
        body: "Versión A",
      }),
      messaging(owner).saveDraft({ idempotencyKey: newKey("race-b"), threadId, body: "Versión B" }),
    ]);
    const statuses = [a.status, b.status].sort();
    expect(statuses).toEqual(["conflict", "ok"]);
    const loser = a.status === "conflict" ? a : b;
    expect(loser).toMatchObject({ status: "conflict", code: "stale_revision" });
    expect(loser.status === "conflict" && loser.message).toContain("ya creó un borrador");
    expect(
      await countRows("message_drafts", "thread_id = $1 and status = 'active'", [threadId]),
    ).toBe(1);
  });

  it("records an explicit send as unavailable: no message, no delivery state, draft kept", async () => {
    const threadId = await thread("whatsapp");
    const service = messaging(reception);
    const draft = ok(
      await service.saveDraft({ idempotencyKey: newKey("d"), threadId, body: "Hola" }),
    );
    const key = newKey("send");
    const sent = await service.sendAsUser({
      idempotencyKey: key,
      draftId: draft.draftId,
      expectedRevision: draft.revision,
    });
    expect(sent).toMatchObject({
      status: "provider_pending",
      code: "channel_unavailable",
      channel: "whatsapp",
      draftId: draft.draftId,
      replayed: false,
    });
    expect(sent.message).toContain("no se envió");
    const replay = await service.sendAsUser({
      idempotencyKey: key,
      draftId: draft.draftId,
      expectedRevision: draft.revision,
    });
    expect(replay).toMatchObject({ status: "provider_pending", replayed: true });

    expect(await countRows("messages")).toBe(0);
    const { rows } = await db.query(
      `select outcome, channel, draft_revision from public.message_send_attempts where draft_id = $1`,
      [draft.draftId],
    );
    expect(rows).toEqual([
      { outcome: "channel_unavailable", channel: "whatsapp", draft_revision: 1 },
    ]);
    const detail = ok(await service.getThread(threadId));
    expect(detail.draft).toMatchObject({ id: draft.draftId, revision: 1, body: "Hola" });
    expect(detail.sendAttempts).toHaveLength(1);
    expect(
      await countRows("audit_events", "action = 'messaging.send_unavailable' and record_id = $1", [
        draft.draftId,
      ]),
    ).toBe(1);
    // A send of an older draft revision is refused instead of sending stale text.
    ok(
      await service.saveDraft({
        idempotencyKey: newKey("edit"),
        threadId,
        draftId: draft.draftId,
        expectedRevision: 1,
        body: "Hola, versión 2",
      }),
    );
    expect(
      await service.sendAsUser({
        idempotencyKey: newKey("old"),
        draftId: draft.draftId,
        expectedRevision: 1,
      }),
    ).toMatchObject({ status: "conflict", code: "stale_revision" });
    // No database path can claim delivery: the outcome column accepts only unavailable.
    const err = await pgError(
      db.query(
        `insert into public.message_send_attempts (property_id, thread_id, draft_id, draft_revision, channel, outcome, actor_id)
         select property_id, thread_id, id, revision, 'whatsapp', 'sent', created_by from public.message_drafts where id = $1`,
        [draft.draftId],
      ),
    );
    expect(err.code).toBe("23514");
  });
});

describe("proposed event intake (privileged seam, no callback)", () => {
  const event = (over: Partial<Parameters<typeof ingest>[1]> = {}) => ({
    propertyId: VOLCAN,
    channel: "email",
    eventKey: "evt-0001-email",
    conversationId: "mail-conv-1",
    messageId: "<m1@example.test>",
    body: "Hola, ¿tienen estacionamiento?",
    senderDisplay: "Ana Ficticia",
    senderAddress: "ana@example.test",
    occurredAt: "2026-11-01T15:00:00Z",
    ...over,
  });

  it("is not executable by anon or authenticated roles", async () => {
    const { rows } = await db.query(
      `select has_function_privilege('authenticated', 'private.ingest_message_event(uuid,text,text,text,text,text,text,text,jsonb,timestamptz)', 'execute') as auth,
              has_function_privilege('anon', 'private.ingest_message_event(uuid,text,text,text,text,text,text,text,jsonb,timestamptz)', 'execute') as anon`,
    );
    expect(rows[0]).toEqual({ auth: false, anon: false });
  });

  it("replays the same event on the same channel and refuses a changed payload", async () => {
    const first = await ingest(db, event());
    expect(first.replayed).toBe(false);
    expect(await ingest(db, event())).toEqual({ ...first, replayed: true });
    const err = await pgError(ingest(db, event({ body: "texto cambiado" })));
    expect(err).toMatchObject({ code: "PT409", message: "event_key_reused" });
    expect(await countRows("messages")).toBe(1);
  });

  it("treats the same event key on another channel as an independent event", async () => {
    const email = await ingest(db, event());
    const whatsapp = await ingest(
      db,
      event({ channel: "whatsapp", conversationId: "wa-50600008888", messageId: "wamid.1" }),
    );
    expect(whatsapp.replayed).toBe(false);
    expect(whatsapp.message_id).not.toBe(email.message_id);
    expect(whatsapp.thread_id).not.toBe(email.thread_id);
    expect(await countRows("messages")).toBe(2);
  });

  it("stores one message for a provider redelivery under a new event key", async () => {
    const first = await ingest(db, event());
    const again = await ingest(db, event({ eventKey: "evt-0002-email-retry" }));
    expect(again).toEqual({ ...first, replayed: true });
    const err = await pgError(ingest(db, event({ eventKey: "evt-0003", body: "otro" })));
    expect(err).toMatchObject({ code: "PT409", message: "message_conflict" });
    expect(await countRows("messages")).toBe(1);
  });

  it("validates bounded body, sender and attachment metadata", async () => {
    const cases: Array<[Partial<Parameters<typeof ingest>[1]>, string]> = [
      [{ body: "x".repeat(20_001) }, "body_too_long"],
      [{ body: "   ", attachments: [] }, "body_required"],
      [{ senderDisplay: "x".repeat(201) }, "sender_display_invalid"],
      [{ senderAddress: "x".repeat(321) }, "sender_address_invalid"],
      [{ messageId: "x".repeat(301) }, "external_message_id_invalid"],
      [{ eventKey: "short" }, "event_invalid"],
      [{ channel: "sms" }, "channel_invalid"],
      [{ attachments: { name: "a" } }, "attachments_invalid"],
      [
        { attachments: Array.from({ length: 21 }, () => ({ name: "a.pdf" })) },
        "attachments_invalid",
      ],
      [{ attachments: ["a.pdf"] }, "attachments_invalid"],
      [{ attachments: [{ content_type: "image/png" }] }, "attachments_invalid"],
      [{ attachments: [{ name: "a", size_bytes: -1 }] }, "attachments_invalid"],
      [{ attachments: [{ name: "a", size_bytes: 1.5 }] }, "attachments_invalid"],
      [{ attachments: [{ name: "x".repeat(201) }] }, "attachments_invalid"],
      [{ attachments: [{ name: "a", provider_ref: 7 }] }, "attachments_invalid"],
    ];
    for (const [over, detail] of cases) {
      const err = await pgError(ingest(db, event({ eventKey: newKey("bounds"), ...over })));
      expect(err, detail).toMatchObject({ code: "PT422", detail });
    }
    expect(await countRows("messages")).toBe(0);
    expect(await countRows("message_threads")).toBe(0);

    // Accepted metadata is normalized: unknown keys are dropped, no file content is stored.
    const okEvent = await ingest(
      db,
      event({
        body: "",
        attachments: [
          {
            name: " foto.jpg ",
            content_type: "image/jpeg",
            size_bytes: 2048,
            url: "https://x",
            data: "AAAA",
          },
        ],
      }),
    );
    const { rows } = await db.query(`select attachments from public.messages where id = $1`, [
      okEvent.message_id,
    ]);
    expect(rows[0].attachments).toEqual([
      { name: "foto.jpg", content_type: "image/jpeg", size_bytes: 2048 },
    ]);
  });

  it("creates unlinked threads (never matched by sender) that staff link explicitly", async () => {
    const r = await booking(reception, "Ana Ficticia");
    // The sender address matches the guest's email, but intake never links by address.
    const e = await ingest(
      db,
      event({ senderAddress: "huesped@example.test", body: "<img src=x onerror=alert(1)>" }),
    );
    const service = messaging(reception);
    const before = ok(await service.getThread(e.thread_id));
    expect(before).toMatchObject({
      channel: "email",
      externalConversationId: "mail-conv-1",
      guest: { state: "none" },
      stay: null,
    });
    expect(before.messages[0]).toMatchObject({
      direction: "inbound",
      deliveryState: "received",
      externalMessageId: "<m1@example.test>",
      body: "<img src=x onerror=alert(1)>",
      providerOccurredAt: "2026-11-01T15:00:00+00:00",
    });

    const linked = ok(
      await service.linkThread({
        idempotencyKey: newKey("link"),
        threadId: e.thread_id,
        expectedRevision: before.revision,
        guestId: r.guest.id,
        reservationId: r.id,
      }),
    );
    expect(linked.revision).toBe(before.revision + 1);
    const after = ok(await service.getThread(e.thread_id));
    expect(after).toMatchObject({ guest: { state: "linked" }, stay: { code: r.code } });
    expect(
      await service.linkThread({
        idempotencyKey: newKey("link2"),
        threadId: e.thread_id,
        expectedRevision: before.revision,
        guestId: r.guest.id,
      }),
    ).toMatchObject({ status: "conflict", code: "stale_revision" });
    // A later event in the same provider conversation lands in the linked thread.
    const next = await ingest(db, event({ eventKey: "evt-0009", messageId: "<m2@example.test>" }));
    expect(next.thread_id).toBe(e.thread_id);
    expect(ok(await service.getThread(e.thread_id)).messages).toHaveLength(2);
  });
});
