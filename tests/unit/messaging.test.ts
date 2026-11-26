// P10 unit checks: channel/thread/draft validation, permission and error mapping, draft
// state and explicit-send outcomes. The database is replaced by a minimal fake; the real
// proposal SQL is exercised by the slot-6 integration suite.
import { describe, expect, it } from "vitest";
import type { Actor, Permission } from "@/contracts/access";
import type { OperationResult } from "@/contracts/result";
import {
  CHANNELS,
  CHANNEL_LABELS,
  channelAvailability,
  createMessagingService,
  createThreadSchema,
  isChannel,
  linkThreadSchema,
  mapMessagingError,
  parseAttachments,
  resolveChannelSender,
  saveDraftSchema,
  type GuestReadPort,
} from "@/modules/messaging";
import type { GuestProfile } from "@/modules/reservations";
import type { AppSupabaseClient } from "@/platform/supabase/types";

const PROPERTY = "10000000-0000-4000-8000-000000000001";
const THREAD = "60000000-0000-4000-8000-000000000001";
const DRAFT = "61000000-0000-4000-8000-000000000001";
const GUEST = "50000000-0000-4000-8000-000000000001";
const RESERVATION = "70000000-0000-4000-8000-000000000001";
const KEY = "unit-key-0001";

function actor(permissions: Permission[]): Actor {
  return {
    userId: "u1",
    email: null,
    displayName: "Demo",
    role: "reception",
    permissions: new Set(permissions),
    property: {
      id: PROPERTY,
      slug: "demo-volcan",
      name: "Posada Demo",
      timezone: "America/Costa_Rica",
      defaultCurrency: "USD",
      isFixture: true,
    },
  };
}
const RECEPTION = actor(["messages.view", "messages.send", "reservations.view"]);

type Call = { fn: string; args: Record<string, unknown> };
type Filters = Array<[string, string, unknown]>;

/** Records rpc calls and table filters; returns canned rows per table. */
function fakeClient(opts: {
  rpc?: { data: unknown; error: unknown };
  tables?: Record<string, unknown[]>;
}) {
  const calls: Call[] = [];
  const queries: Array<{ table: string; filters: Filters }> = [];
  const client = {
    rpc(fn: string, args: Record<string, unknown>) {
      calls.push({ fn, args });
      return Promise.resolve(opts.rpc ?? { data: null, error: null });
    },
    from(table: string) {
      const filters: Filters = [];
      queries.push({ table, filters });
      let single = false;
      const q = {
        select: () => q,
        eq: (c: string, v: unknown) => (filters.push(["eq", c, v]), q),
        in: (c: string, v: unknown) => (filters.push(["in", c, v]), q),
        is: () => q,
        gt: () => q,
        order: () => q,
        limit: () => q,
        maybeSingle: () => ((single = true), q),
        then(resolve: (r: { data: unknown; error: null }) => unknown) {
          const rows = opts.tables?.[table] ?? [];
          return Promise.resolve(resolve({ data: single ? (rows[0] ?? null) : rows, error: null }));
        },
      };
      return q;
    },
  };
  return { client: client as unknown as AppSupabaseClient, calls, queries };
}

const guestProfile: GuestProfile = {
  id: GUEST,
  fullName: "Ana Ficticia",
  email: null,
  phone: null,
  notes: null,
  source: null,
  sourceReference: null,
  revision: 1,
  createdAt: "2026-11-01T00:00:00Z",
  updatedAt: "2026-11-01T00:00:00Z",
  stays: [
    {
      reservationId: RESERVATION,
      code: "R-1001",
      status: "confirmed",
      role: "primary",
      arrival: "2027-01-10" as never,
      departure: "2027-01-12" as never,
    },
  ],
};
const guests = (result?: OperationResult<GuestProfile>): GuestReadPort => ({
  getGuest: async () => result ?? { status: "ok", data: guestProfile },
});

describe("channels", () => {
  it("supports the four required channel identifiers with Spanish labels", () => {
    expect(CHANNELS).toEqual(["email", "whatsapp", "booking", "expedia"]);
    expect(CHANNEL_LABELS.booking).toBe("Booking.com");
    expect(isChannel("sms")).toBe(false);
    expect(isChannel("expedia")).toBe(true);
  });

  it("reports every channel as unavailable: P10 configures no adapter", () => {
    for (const channel of CHANNELS) {
      expect(resolveChannelSender(channel)).toBeNull();
      const availability = channelAvailability(channel);
      expect(availability.state).toBe("unavailable");
      if (availability.state === "unavailable") {
        expect(availability.message).toContain("no está conectado");
        expect(availability.message).toContain("no se envió");
      }
    }
  });
});

describe("validation", () => {
  it("rejects unknown channels and missing guests for a new thread", () => {
    const base = { idempotencyKey: KEY, guestId: GUEST };
    expect(createThreadSchema.safeParse({ ...base, channel: "sms" }).success).toBe(false);
    expect(createThreadSchema.safeParse({ ...base, channel: "email" }).success).toBe(true);
    expect(
      createThreadSchema.safeParse({ idempotencyKey: KEY, channel: "email", guestId: "" }).success,
    ).toBe(false);
    const long = createThreadSchema.safeParse({
      ...base,
      channel: "email",
      subject: "x".repeat(201),
    });
    expect(long.success).toBe(false);
  });

  it("requires a guest before a stay can be linked", () => {
    const r = linkThreadSchema.safeParse({
      idempotencyKey: KEY,
      threadId: THREAD,
      expectedRevision: 1,
      reservationId: RESERVATION,
    });
    expect(r.success).toBe(false);
    expect(r.error?.issues[0]?.message).toContain("primero vincule al huésped");
  });

  it("requires draft text within limits and a revision when editing", () => {
    const base = { idempotencyKey: KEY, threadId: THREAD };
    expect(saveDraftSchema.safeParse({ ...base, body: "   " }).success).toBe(false);
    expect(saveDraftSchema.safeParse({ ...base, body: "x".repeat(10_001) }).success).toBe(false);
    expect(saveDraftSchema.safeParse({ ...base, body: "Hola" }).success).toBe(true);
    expect(saveDraftSchema.safeParse({ ...base, body: "Hola", draftId: DRAFT }).success).toBe(
      false,
    );
    expect(
      saveDraftSchema.safeParse({ ...base, body: "Hola", draftId: DRAFT, expectedRevision: 2 })
        .success,
    ).toBe(true);
  });

  it("keeps only bounded, typed attachment metadata from untrusted rows", () => {
    expect(parseAttachments("nope")).toEqual([]);
    const parsed = parseAttachments([
      { name: "<b>factura</b>.pdf", content_type: "application/pdf", size_bytes: 1200, url: "x" },
      { name: "", size_bytes: "big" },
      42,
    ]);
    expect(parsed).toEqual([
      { name: "<b>factura</b>.pdf", contentType: "application/pdf", sizeBytes: 1200 },
      { name: "Adjunto sin nombre", contentType: null, sizeBytes: null },
    ]);
    expect(parseAttachments(Array.from({ length: 30 }, () => ({ name: "a" })))).toHaveLength(20);
  });
});

describe("error mapping", () => {
  const err = (code: string, message: string, details: string | null = null) => ({
    code,
    message,
    details: details as string,
    hint: "",
  });

  it("maps messaging codes to explicit Spanish outcomes", () => {
    expect(mapMessagingError(err("PT404", "thread_not_found"))).toMatchObject({
      status: "not_found",
      message: "La conversación no existe.",
    });
    expect(mapMessagingError(err("PT404", "draft_not_found")).status).toBe("not_found");
    expect(mapMessagingError(err("PT403", "permission_denied"))).toMatchObject({
      status: "denied",
      code: "permission_denied",
    });
    expect(mapMessagingError(err("PT401", "not_authenticated"))).toMatchObject({
      status: "denied",
      code: "not_authenticated",
    });
    expect(
      mapMessagingError(err("PT422", "validation_failed", "stay_guest_mismatch")),
    ).toMatchObject({ status: "validation", message: "El huésped no forma parte de esa estadía." });
    expect(mapMessagingError(err("PT422", "validation_failed", "guest_invalid")).message).toBe(
      "El huésped no pertenece a este hotel.",
    );
  });

  it("maps draft conflicts, including a lost first-draft race, to a reload conflict", () => {
    expect(mapMessagingError(err("PT409", "draft_exists"))).toMatchObject({
      status: "conflict",
      code: "stale_revision",
    });
    expect(mapMessagingError(err("PT409", "draft_exists")).message).toContain("Recargue");
    expect(mapMessagingError(err("PT409", "stale_revision")).status).toBe("conflict");
    expect(mapMessagingError(err("PT409", "draft_discarded")).message).toContain("descartado");
    expect(mapMessagingError(err("PT409", "idempotency_key_reused")).code).toBe(
      "idempotency_key_reused",
    );
  });

  it("never lets an unknown messaging code read as an inventory outcome", () => {
    const conflict = mapMessagingError(err("PT409", "something_new"));
    expect(conflict).toMatchObject({ status: "conflict", code: "stale_revision" });
    expect(mapMessagingError(err("PT404", "other")).status).toBe("not_found");
    expect(mapMessagingError(err("PT422", "validation_failed", "unknown")).message).toBe(
      "Revise los datos ingresados.",
    );
    expect(mapMessagingError(err("XX000", "boom")).status).toBe("retryable_failure");
  });
});

describe("service permissions", () => {
  it("denies reads without messages.view before touching the database", async () => {
    const { client, queries } = fakeClient({});
    const service = createMessagingService(client, actor(["messages.send"]), {
      guests: guests(),
    });
    expect(await service.listThreads()).toMatchObject({ status: "denied" });
    expect(await service.getThread(THREAD)).toMatchObject({ status: "denied" });
    expect(queries).toHaveLength(0);
  });

  it("denies drafts and sends without messages.send before calling the database", async () => {
    const { client, calls } = fakeClient({});
    const service = createMessagingService(client, actor(["messages.view"]), {
      guests: guests(),
    });
    const draft = await service.saveDraft({ idempotencyKey: KEY, threadId: THREAD, body: "Hola" });
    const send = await service.sendAsUser({
      idempotencyKey: KEY,
      draftId: DRAFT,
      expectedRevision: 1,
    });
    const thread = await service.createThread({
      idempotencyKey: KEY,
      channel: "email",
      guestId: GUEST,
    });
    for (const r of [draft, send, thread]) {
      expect(r).toMatchObject({ status: "denied", code: "permission_denied" });
    }
    expect(calls).toHaveLength(0);
  });

  it("scopes every read to the actor's property", async () => {
    const { client, queries } = fakeClient({});
    const service = createMessagingService(client, RECEPTION, { guests: guests() });
    await service.getThread(THREAD);
    expect(queries.length).toBeGreaterThan(0);
    for (const q of queries) {
      expect(q.filters).toContainEqual(["eq", "property_id", PROPERTY]);
    }
    expect(await service.getThread("not-a-uuid")).toMatchObject({ status: "not_found" });
  });
});

describe("drafts and explicit send", () => {
  it("creates a draft through save_draft without a revision and edits with one", async () => {
    const created = fakeClient({
      rpc: {
        data: { thread_id: THREAD, draft_id: DRAFT, revision: 1, replayed: false },
        error: null,
      },
    });
    const service = createMessagingService(created.client, RECEPTION, { guests: guests() });
    const r = await service.saveDraft({ idempotencyKey: KEY, threadId: THREAD, body: " Hola " });
    expect(r).toEqual({
      status: "ok",
      data: { threadId: THREAD, draftId: DRAFT, revision: 1, replayed: false },
    });
    expect(created.calls[0]).toMatchObject({
      fn: "messaging_mutate",
      args: {
        p_property_id: PROPERTY,
        p_action: "save_draft",
        p_payload: { thread_id: THREAD, body: "Hola" },
      },
    });

    const edited = fakeClient({
      rpc: {
        data: { thread_id: THREAD, draft_id: DRAFT, revision: 2, replayed: false },
        error: null,
      },
    });
    await createMessagingService(edited.client, RECEPTION, { guests: guests() }).saveDraft({
      idempotencyKey: KEY,
      threadId: THREAD,
      body: "Hola de nuevo",
      draftId: DRAFT,
      expectedRevision: 1,
    });
    expect(edited.calls[0]!.args.p_payload).toEqual({
      thread_id: THREAD,
      body: "Hola de nuevo",
      draft_id: DRAFT,
      expected_revision: 1,
    });
  });

  it("returns an honest pending/unavailable outcome for an explicit send and never success", async () => {
    const { client, calls } = fakeClient({
      rpc: {
        data: {
          thread_id: THREAD,
          draft_id: DRAFT,
          revision: 3,
          outcome: "channel_unavailable",
          channel: "whatsapp",
          attempt_id: 7,
          replayed: false,
        },
        error: null,
      },
    });
    const service = createMessagingService(client, RECEPTION, { guests: guests() });
    const r = await service.sendAsUser({
      idempotencyKey: KEY,
      draftId: DRAFT,
      expectedRevision: 3,
    });
    expect(r).toEqual({
      status: "provider_pending",
      code: "channel_unavailable",
      message:
        "WhatsApp no está conectado en esta instalación. El mensaje no se envió; el borrador se conserva.",
      channel: "whatsapp",
      draftId: DRAFT,
      attemptId: 7,
      replayed: false,
    });
    expect(calls[0]).toMatchObject({
      fn: "messaging_mutate",
      args: { p_action: "request_send", p_payload: { draft_id: DRAFT, expected_revision: 3 } },
    });
  });

  it("treats any unexpected send response as a retryable failure, not a delivery", async () => {
    const { client } = fakeClient({
      rpc: { data: { outcome: "delivered", channel: "email" }, error: null },
    });
    const service = createMessagingService(client, RECEPTION, { guests: guests() });
    const r = await service.sendAsUser({
      idempotencyKey: KEY,
      draftId: DRAFT,
      expectedRevision: 1,
    });
    expect(r.status).toBe("retryable_failure");
  });

  it("maps a stale send to a conflict and keeps the draft", async () => {
    const { client } = fakeClient({
      rpc: {
        data: null,
        error: { code: "PT409", message: "stale_revision", details: null, hint: "" },
      },
    });
    const service = createMessagingService(client, RECEPTION, { guests: guests() });
    const r = await service.sendAsUser({
      idempotencyKey: KEY,
      draftId: DRAFT,
      expectedRevision: 1,
    });
    expect(r).toMatchObject({ status: "conflict", code: "stale_revision" });
  });
});

describe("thread reads", () => {
  const threadRow = {
    id: THREAD,
    channel: "booking",
    guest_id: GUEST,
    reservation_id: RESERVATION,
    external_conversation_id: "bk-conv-1",
    subject: null,
    revision: 2,
    last_message_at: "2026-11-01T12:00:00Z",
    created_at: "2026-11-01T10:00:00Z",
    updated_at: "2026-11-01T12:00:00Z",
  };
  const message = (id: string, at: string, body: string) => ({
    id,
    direction: "inbound",
    body,
    sender_display: "Ana",
    sender_address: null,
    attachments: [],
    external_message_id: `ext-${id}`,
    delivery_state: "received",
    error_code: null,
    error_detail: null,
    provider_occurred_at: at,
    recorded_at: "2026-11-02T00:00:00Z",
  });

  it("links the guest and stay through the guest read port and orders messages by provider time", async () => {
    const { client } = fakeClient({
      tables: {
        message_threads: [threadRow],
        messages: [
          message("m2", "2026-11-01T12:00:00Z", "segundo"),
          message("m1", "2026-11-01T11:00:00Z", "<script>alert(1)</script>"),
        ],
        message_drafts: [
          { id: DRAFT, thread_id: THREAD, body: "borrador", revision: 1, updated_at: "x" },
        ],
        message_send_attempts: [],
      },
    });
    const service = createMessagingService(client, RECEPTION, { guests: guests() });
    const r = await service.getThread(THREAD);
    expect(r.status).toBe("ok");
    if (r.status !== "ok") return;
    expect(r.data.guest).toMatchObject({ state: "linked", fullName: "Ana Ficticia" });
    expect(r.data.stay).toMatchObject({ code: "R-1001" });
    expect(r.data.messages.map((m) => m.id)).toEqual(["m1", "m2"]);
    // Untrusted text is returned verbatim as data; rendering escapes it.
    expect(r.data.messages[0]!.body).toBe("<script>alert(1)</script>");
    expect(r.data.draft).toMatchObject({ id: DRAFT, revision: 1 });
  });

  it("shows a guest read failure as unavailable instead of guessing", async () => {
    const { client } = fakeClient({
      tables: {
        message_threads: [threadRow],
        messages: [],
        message_drafts: [],
        message_send_attempts: [],
      },
    });
    const service = createMessagingService(client, RECEPTION, {
      guests: guests({ status: "not_found", code: "guest_not_found", message: "x" }),
    });
    const r = await service.getThread(THREAD);
    expect(r.status === "ok" && r.data.guest.state).toBe("unavailable");
    expect(r.status === "ok" && r.data.stay).toBeNull();
  });

  it("returns not_found for a thread outside the property (no row under the property filter)", async () => {
    const { client } = fakeClient({ tables: {} });
    const service = createMessagingService(client, RECEPTION, { guests: guests() });
    expect(await service.getThread(THREAD)).toMatchObject({
      status: "not_found",
      code: "thread_not_found",
    });
  });
});

describe("unanswered SQL page contract", () => {
  const row = {
    id: THREAD,
    channel: "email",
    guest_id: GUEST,
    reservation_id: RESERVATION,
    external_conversation_id: "fictional",
    subject: "Pregunta",
    revision: 1,
    last_message_at: "2026-11-07T12:00:00Z",
    created_at: "2026-11-01T00:00:00Z",
    updated_at: "2026-11-07T12:00:00Z",
    has_draft: true,
  };
  it("uses one scoped RPC with exact count, bounded page and guest/draft decoration", async () => {
    const fake = fakeClient({ rpc: { data: { total: 123, threads: [row] }, error: null } });
    const service = createMessagingService(fake.client, RECEPTION, { guests: guests() });
    expect(
      await service.listThreadsAwaitingReplyPage({ limit: 1, offset: 100, channel: "email" }),
    ).toMatchObject({
      status: "ok",
      data: {
        total: 123,
        hasMore: true,
        completeness: "complete",
        threads: [
          {
            id: THREAD,
            hasDraft: true,
            guest: { fullName: "Ana Ficticia" },
            stay: { reservationId: RESERVATION },
          },
        ],
      },
    });
    expect(fake.queries).toEqual([]);
    expect(fake.calls).toEqual([
      {
        fn: "read_unanswered_threads",
        args: {
          p_property_id: PROPERTY,
          p_limit: 1,
          p_offset: 100,
          p_channel: "email",
        },
      },
    ]);
  });
  it("distinguishes empty and out-of-range pages from failed, malformed or truncated reads", async () => {
    for (const total of [0, 3]) {
      const fake = fakeClient({ rpc: { data: { total, threads: [] }, error: null } });
      expect(
        await createMessagingService(fake.client, RECEPTION, {
          guests: guests(),
        }).listThreadsAwaitingReplyPage({ offset: 10 }),
      ).toMatchObject({
        status: "ok",
        data: { total, threads: [], hasMore: false },
      });
    }
    for (const rpc of [
      { data: null, error: { code: "08006", message: "offline", details: "", hint: "" } },
      { data: null, error: null },
      { data: { total: 200, threads: [] }, error: null },
    ]) {
      const fake = fakeClient({ rpc });
      expect(
        await createMessagingService(fake.client, RECEPTION, {
          guests: guests(),
        }).listThreadsAwaitingReplyPage(),
      ).toMatchObject({ status: "retryable_failure" });
    }
  });
  it("keeps denied distinct and does not query without view permission", async () => {
    const fake = fakeClient({});
    expect(
      await createMessagingService(fake.client, actor([]), {
        guests: guests(),
      }).listThreadsAwaitingReplyPage(),
    ).toMatchObject({ status: "denied" });
    expect(fake.calls).toEqual([]);
    const revoked = fakeClient({
      rpc: {
        data: null,
        error: { code: "PT403", message: "permission_denied", details: "", hint: "" },
      },
    });
    expect(
      await createMessagingService(revoked.client, RECEPTION, {
        guests: guests(),
      }).listThreadsAwaitingReplyPage(),
    ).toMatchObject({ status: "denied" });
  });
  it("validates page boundaries before querying", async () => {
    const fake = fakeClient({});
    const service = createMessagingService(fake.client, RECEPTION, { guests: guests() });
    for (const options of [{ limit: 0 }, { limit: 101 }, { offset: -1 }, { offset: 0.5 }]) {
      expect(await service.listThreadsAwaitingReplyPage(options)).toMatchObject({
        status: "validation",
      });
    }
    expect(fake.calls).toEqual([]);
  });
  it("marks failed guest metadata partial while preserving exact outstanding count", async () => {
    const fake = fakeClient({ rpc: { data: { total: 1, threads: [row] }, error: null } });
    const service = createMessagingService(fake.client, RECEPTION, {
      guests: {
        getGuest: async () => {
          throw new Error("offline");
        },
      },
    });
    expect(await service.listThreadsAwaitingReplyPage()).toMatchObject({
      status: "ok",
      data: {
        total: 1,
        completeness: "partial",
        threads: [{ hasDraft: true, guest: { state: "unavailable" } }],
      },
    });
    expect(await service.listThreadsAwaitingReply()).toMatchObject({
      status: "ok",
      data: [{ id: THREAD }],
    });
  });
  it("handles rejected transport promises explicitly", async () => {
    const client = {
      rpc: async () => {
        throw new Error("offline");
      },
    } as unknown as AppSupabaseClient;
    expect(
      await createMessagingService(client, RECEPTION, {
        guests: guests(),
      }).listThreadsAwaitingReplyPage(),
    ).toMatchObject({ status: "retryable_failure" });
  });
});
