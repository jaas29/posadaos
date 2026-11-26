// P14 REAL-DB EVIDENCE against this slot's local database and the Booking.com FAKE server
// (tests/fixtures/ota/booking-fake.ts, ASSUMED wire shapes). Fictional data only; nothing
// contacts Booking.com and nothing here is provider certification.
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readOtaRuntime } from "@/modules/channels/ota";
import {
  startFakeBooking,
  type FakeBooking,
  type FakeBookingReservation,
} from "../fixtures/ota/booking-fake";
import { xmlElements } from "../fixtures/ota/fake-http";
import { TYPES, VOLCAN, newKey } from "./helpers";
import {
  ACCOUNTS,
  RATE_PLAN,
  changeRate,
  countWhere,
  fillStandard,
  harness,
  jobs,
  mapStandard,
  night,
  otaPool,
  owner,
  reservationByExternal,
  resetOta,
} from "./ota-support";

let pool: pg.Pool;
let fake: FakeBooking;

const iso = (minutes: number) => new Date(Date.UTC(2026, 10, 1, 12, minutes)).toISOString();

function booking(
  id: string,
  status: FakeBookingReservation["status"],
  minutes: number,
  arrival = night(5),
  departure = night(7),
  adults = 2,
): FakeBookingReservation {
  return {
    reservation_id: id,
    status,
    last_modified: iso(minutes),
    guest: {
      first_name: "Lucía",
      last_name: "Ficticia",
      email: "lucia@huesped.test",
      telephone: "+506 0000 0000",
    },
    rooms: [
      {
        room_id: "STD-EXT",
        rate_id: "BAR-EXT",
        arrival_date: arrival,
        departure_date: departure,
        number_of_adults: adults,
      },
    ],
    total_price: { amount: "240.00", currency: "USD" },
  };
}

beforeAll(async () => {
  pool = otaPool();
  fake = await startFakeBooking();
});
afterAll(async () => {
  await fake.close();
  await pool.end();
});
beforeEach(async () => {
  await resetOta(pool);
  fake.reset();
});

describe("Booking.com without access (unconfigured)", () => {
  it("reports needs-access in Spanish and parks ARI work without any attempt", async () => {
    const runtime = readOtaRuntime("booking", {});
    expect(runtime.state).toBe("unconfigured");
    expect(runtime.state === "unconfigured" && runtime.message).toMatch(/needs-access/);
    expect(readOtaRuntime("booking", { POSADA_BOOKING_MODE: "live" }).state).toBe("unconfigured");
    expect(
      readOtaRuntime("booking", {
        POSADA_BOOKING_MODE: "fake",
        POSADA_BOOKING_ENDPOINT: "https://supply-xml.booking.com",
      }).state,
    ).toBe("unconfigured");

    await mapStandard("booking");
    const h = harness(pool, "booking", null);
    const summary = await h.sync();
    expect(summary.accounts.find((a) => a.provider === "booking")?.outcome).toBe("no_runtime");
    await h.runWorker();
    const all = await jobs(pool, "booking");
    expect(all.map((j) => j.kind).sort()).toEqual([
      "inventory.publish",
      "rates.publish",
      "restrictions.publish",
    ]);
    for (const j of all) {
      expect(j.state).toBe("parked");
      expect(j.park_reason).toBe("provider_unconfigured");
      expect(j.attempts).toBe(0);
    }
    expect(fake.requests).toHaveLength(0);

    // After the (fake) runtime exists, the owner resumes the parked work: delivered once.
    const configured = harness(pool, "booking", { url: fake.url, token: fake.token });
    const { client } = await owner();
    const { data, error } = await client.rpc("channel_resume_parked", {
      p_property_id: VOLCAN,
      p_provider: "booking",
      p_account_ref: ACCOUNTS.booking,
      p_reason: "Simulador local configurado para la prueba",
    });
    expect(error).toBeNull();
    expect(data).toBe(3);
    await configured.runWorker();
    expect((await jobs(pool, "booking")).every((j) => j.state === "succeeded")).toBe(true);
    expect(fake.xmlPosts("/ota/OTA_HotelAvailNotif")).toHaveLength(2);
    expect(fake.xmlPosts("/ota/OTA_HotelRateAmountNotif")).toHaveLength(1);
  });

  it("reception cannot configure accounts or mappings", async () => {
    const { signedIn, USERS } = await import("./helpers");
    const { client } = await signedIn(USERS.reception);
    const { error } = await client.rpc("ota_mapping_set", {
      p_property_id: VOLCAN,
      p_provider: "booking",
      p_room_type_id: TYPES.standard,
      p_rate_plan_id: RATE_PLAN,
      p_external_room_id: "X",
      p_external_rate_id: "Y",
      p_reason: "intento de recepción",
    });
    expect(error?.message).toBe("permission_denied");
  });
});

describe("Booking.com ARI push", () => {
  it("publishes availability, rates and restrictions from P02/P05 data", async () => {
    await mapStandard("booking");
    await changeRate(night(0), night(3), "12500");
    const h = harness(pool, "booking", { url: fake.url, token: fake.token });
    await h.sync();
    await h.runWorker();
    const avail = fake.xmlPosts("/ota/OTA_HotelAvailNotif");
    const inventory = avail.find((x) => x.includes("BookingLimit"))!;
    const limits = xmlElements(inventory, "AvailStatusMessage");
    expect(limits[0]).toEqual({ BookingLimit: "3" }); // three active standard rooms
    const rates = xmlElements(fake.xmlPosts("/ota/OTA_HotelRateAmountNotif")[0]!, "BaseByGuestAmt");
    expect(rates[0]).toMatchObject({ AmountAfterTax: "125.00", CurrencyCode: "USD" });
    const restrictions = avail.find((x) => x.includes("RatePlanCode"))!;
    // Priced nights open, unpriced nights published closed (never guessed).
    expect(restrictions).toContain('Status="Open"');
    expect(restrictions).toContain('Status="Close"');
    // An unchanged snapshot enqueues nothing.
    const again = await h.sync();
    expect(again.ari).toEqual({ enqueued: 0, unchanged: 3 });
  });

  it("coalesces an ARI revision burst to the latest snapshot", async () => {
    await mapStandard("booking");
    const h = harness(pool, "booking", { url: fake.url, token: fake.token });
    // Burst of five P05 changes between two planner runs -> one rates job, latest value.
    for (const amount of ["10000", "10100", "10200", "10300", "10400"]) {
      await changeRate(night(1), night(2), amount);
    }
    await h.sync();
    expect(await jobs(pool, "booking", "rates.publish")).toHaveLength(1);
    // Three planner runs interleaved with changes before the worker runs: P13 supersedes the
    // older queued revisions; only the newest is dispatched.
    await changeRate(night(1), night(2), "20000");
    await h.sync();
    await changeRate(night(1), night(2), "30000");
    await h.sync();
    const queued = await jobs(pool, "booking", "rates.publish");
    expect(queued.map((j) => j.state)).toEqual(["superseded", "superseded", "pending"]);
    fake.requests.length = 0;
    await h.runWorker();
    const posts = fake.xmlPosts("/ota/OTA_HotelRateAmountNotif");
    expect(posts).toHaveLength(1);
    expect(xmlElements(posts[0]!, "BaseByGuestAmt")[0]).toMatchObject({ AmountAfterTax: "300.00" });
    const latest = (await jobs(pool, "booking", "rates.publish")).at(-1)!;
    const { rows } = await pool.query(
      `select w.published_revision from public.channel_revision_watermarks w
       join public.channel_jobs j on j.scope_key = w.scope_key where j.id = $1`,
      [latest.id],
    );
    expect(String((rows[0] as { published_revision: string }).published_revision)).toBe(
      latest.source_revision,
    );
  });

  it("retries a 503, records a 401 as failed, and lets the owner retry it", async () => {
    await mapStandard("booking");
    const h = harness(pool, "booking", { url: fake.url, token: fake.token });
    fake.failNext("/ota/OTA_HotelRateAmountNotif", 503);
    fake.failNext("/ota/OTA_HotelAvailNotif", 401, 2);
    await h.sync();
    await h.runWorker();
    const all = await jobs(pool, "booking");
    const rates = all.find((j) => j.kind === "rates.publish")!;
    expect(rates.state).toBe("succeeded");
    expect(rates.attempts).toBe(2);
    const failed = all.filter((j) => j.state === "failed");
    expect(failed).toHaveLength(2);
    expect(failed.every((j) => j.last_error_code === "provider_auth_rejected")).toBe(true);
    const { client } = await owner();
    for (const j of failed) {
      const { error } = await client.rpc("channel_operator_retry", {
        p_property_id: VOLCAN,
        p_job_id: j.id,
        p_extra: 3,
        p_reason: "Credencial ficticia corregida",
      });
      expect(error).toBeNull();
    }
    await h.runWorker();
    expect((await jobs(pool, "booking")).every((j) => j.state === "succeeded")).toBe(true);
  });
});

describe("Booking.com reservation ingest", () => {
  it("creates, modifies and cancels through the reservation module, keeping the external id", async () => {
    await mapStandard("booking");
    const h = harness(pool, "booking", { url: fake.url, token: fake.token });
    fake.queueReservation(booking("BK-1001", "new", 1));
    const first = await h.sync();
    expect(first.accounts[0]).toMatchObject({ outcome: "pulled", reservations: 1 });
    expect(fake.acked).toContain(`BK-1001@${Date.parse(iso(1))}`);
    await h.runWorker();
    const created = await reservationByExternal(pool, "booking", "BK-1001");
    expect(created).toMatchObject({
      status: "confirmed",
      source: "booking_com",
      source_reference: "BK-1001",
    });
    expect(created!.items).toEqual([
      { type: TYPES.standard, arrival: night(5), departure: night(7), adults: 2 },
    ]);

    fake.queueReservation(booking("BK-1001", "modified", 2, night(6), night(9), 1));
    await h.sync();
    await h.runWorker();
    const modified = await reservationByExternal(pool, "booking", "BK-1001");
    expect(modified!.id).toBe(created!.id);
    expect(modified!.revision).toBe(created!.revision + 1);
    expect(modified!.items).toEqual([
      { type: TYPES.standard, arrival: night(6), departure: night(9), adults: 1 },
    ]);

    fake.queueReservation(booking("BK-1001", "cancelled", 3, night(6), night(9), 1));
    await h.sync();
    await h.runWorker();
    const cancelled = await reservationByExternal(pool, "booking", "BK-1001");
    expect(cancelled!.status).toBe("cancelled");
    expect(
      await countWhere(
        pool,
        "public.room_assignments a join public.stay_items s on s.id = a.stay_item_id where s.reservation_id = $1 and a.released_at is null",
        [created!.id],
      ),
    ).toBe(0);
    // A cancellation never creates a refund or any finance entry.
    expect(await countWhere(pool, "public.financial_entries")).toBe(0);
    expect(
      await countWhere(
        pool,
        "public.audit_events where action like 'reservation.channel_%' and record_id = $1",
        [created!.id],
      ),
    ).toBe(3);
  });

  it("replay and out-of-order delivery create no duplicate", async () => {
    await mapStandard("booking");
    const h = harness(pool, "booking", { url: fake.url, token: fake.token });
    const newer = booking("BK-2002", "modified", 20, night(8), night(10));
    fake.queueReservation(newer);
    await h.sync();
    await h.runWorker();
    // The provider redelivers the same version (no ack seen) and an OLDER version arrives late.
    fake.queueReservation(newer);
    fake.queueReservation(booking("BK-2002", "new", 10));
    await h.sync();
    await h.runWorker();
    expect(await countWhere(pool, "public.reservations where source_reference = 'BK-2002'")).toBe(
      1,
    );
    const r = await reservationByExternal(pool, "booking", "BK-2002");
    expect(r!.items[0]!.arrival).toBe(night(8)); // older version did not overwrite
    const outcomes = await pool.query(
      `select outcome from public.ota_reservation_events where external_reservation_id = 'BK-2002' order by created_at`,
    );
    expect(outcomes.rows.map((x) => (x as { outcome: string }).outcome)).toEqual([
      "created",
      "stale",
    ]);
    // Same inbox job key replayed directly against the SQL entry point: stored result, no write.
    const { rows } = await pool.query(
      `select idempotency_key from public.ota_reservation_events where external_reservation_id = 'BK-2002' limit 1`,
    );
    const key = (rows[0] as { idempotency_key: string }).idempotency_key;
    const event = (await jobs(pool, "booking", "ota.reservation.notify"))[0]!.normalized;
    const replay = await pool.query(
      `select public.ota_ingest_reservation($1, 'booking', $2, $3, $4::jsonb) r`,
      [VOLCAN, ACCOUNTS.booking, key, JSON.stringify(event)],
    );
    expect((replay.rows[0] as { r: { replayed: boolean } }).r.replayed).toBe(true);
    expect(await countWhere(pool, "public.reservations")).toBe(1);
    // Inbox-level replay recorded by P13.
    expect(
      await countWhere(pool, "public.channel_job_events where type = 'replayed'"),
    ).toBeGreaterThan(0);
    // An unknown account is refused (trusted configuration, not payload).
    await expect(
      pool.query(
        `select public.ota_ingest_reservation($1, 'booking', 'otra-cuenta', 'clave-ajena-1', $2::jsonb)`,
        [VOLCAN, JSON.stringify(event)],
      ),
    ).rejects.toMatchObject({ code: "PT422" });
  });

  it("surfaces an overbooking conflict to staff and lets the owner retry it", async () => {
    await mapStandard("booking");
    const direct = await fillStandard(night(5), night(7));
    const h = harness(pool, "booking", { url: fake.url, token: fake.token });
    fake.queueReservation(booking("BK-3003", "new", 30));
    await h.sync();
    await h.runWorker();
    expect(await reservationByExternal(pool, "booking", "BK-3003")).toBeUndefined();
    expect((await jobs(pool, "booking", "ota.reservation.notify"))[0]!.state).toBe("succeeded");
    const { client, service } = await owner();
    const { data: conflicts } = await client
      .from("ota_reservation_conflicts")
      .select("id, kind, status, external_reservation_id, detail")
      .eq("status", "open");
    expect(conflicts).toHaveLength(1);
    expect(conflicts![0]).toMatchObject({
      kind: "overbooking",
      external_reservation_id: "BK-3003",
    });
    // Inventory never exceeded capacity.
    expect(
      await countWhere(
        pool,
        "public.stay_items s join public.reservations r on r.id = s.reservation_id where r.status = 'confirmed'",
      ),
    ).toBe(3);

    // Staff frees one room, then retries the retained provider booking.
    const detail = await service.getReservation(direct[0]!);
    if (detail.status !== "ok") throw new Error("getReservation");
    const cancel = await service.cancelReservation({
      reservationId: direct[0]!,
      expectedRevision: detail.data.revision,
      idempotencyKey: newKey("cancel"),
      reason: "Liberar habitación para la reserva de Booking.com",
    });
    expect(cancel.status).toBe("ok");
    const { data: retried, error } = await client.rpc("ota_conflict_resolve", {
      p_property_id: VOLCAN,
      p_conflict_id: conflicts![0]!.id,
      p_action: "retry",
      p_reason: "Se liberó una habitación",
    });
    expect(error).toBeNull();
    expect((retried as { outcome: string }).outcome).toBe("created");
    expect((await reservationByExternal(pool, "booking", "BK-3003"))!.status).toBe("confirmed");
    const { data: after } = await client
      .from("ota_reservation_conflicts")
      .select("status, resolution")
      .eq("id", conflicts![0]!.id)
      .single();
    expect(after).toEqual({ status: "resolved", resolution: "retried_by_staff" });
  });

  it("an unmapped room becomes a visible conflict, and a malformed pull is never acknowledged", async () => {
    await mapStandard("booking");
    const h = harness(pool, "booking", { url: fake.url, token: fake.token });
    const unmapped = booking("BK-4004", "new", 40);
    unmapped.rooms[0]!.room_id = "SIN-MAPEO";
    fake.queueReservation(unmapped);
    await h.sync();
    await h.runWorker();
    expect(
      await countWhere(
        pool,
        "public.ota_reservation_conflicts where kind = 'unmapped_product' and status = 'open'",
      ),
    ).toBe(1);

    const broken = booking("BK-5005", "new", 50);
    (broken as { last_modified: string }).last_modified = "no-es-fecha";
    fake.queueReservation(broken);
    const summary = await h.sync();
    expect(summary.accounts[0]).toMatchObject({
      outcome: "pull_failed",
      code: "provider_payload_invalid",
    });
    expect(fake.pendingReservations().some((r) => r.reservation_id === "BK-5005")).toBe(true);
    const { rows } = await pool.query(
      `select last_pull_code from public.ota_channel_settings where provider = 'booking'`,
    );
    expect((rows[0] as { last_pull_code: string }).last_pull_code).toBe("provider_payload_invalid");
  });
});

describe("Booking.com guest messages", () => {
  it("links the conversation to the stay, sends a staff reply and records delivery", async () => {
    await mapStandard("booking");
    const h = harness(pool, "booking", { url: fake.url, token: fake.token });
    fake.queueReservation(booking("BK-6006", "new", 60));
    await h.sync();
    await h.runWorker();
    const res = await reservationByExternal(pool, "booking", "BK-6006");
    const msg = {
      message_id: `m-${crypto.randomUUID()}`,
      conversation: { conversation_id: "conv-6006", conversation_reference: "BK-6006" },
      content: "¿Pueden guardar el equipaje antes del check-in? (ficticio)",
      sender: { participant_type: "GUEST" as const, metadata: { name: "Lucía Ficticia" } },
      timestamp: iso(61),
    };
    fake.queueMessage(msg);
    fake.queueMessage({ ...msg, message_id: "propio-1", sender: { participant_type: "PROPERTY" } });
    await h.sync();
    await h.runWorker();
    const { client } = await owner();
    const { data: thread } = await client
      .from("message_threads")
      .select("id, channel, guest_id, reservation_id, external_conversation_id")
      .eq("external_conversation_id", "conv-6006")
      .single();
    expect(thread).toMatchObject({ channel: "booking", reservation_id: res!.id });
    expect(thread!.guest_id).not.toBeNull();
    expect(await countWhere(pool, "public.messages where thread_id = $1", [thread!.id])).toBe(1);

    // Duplicate delivery of the same provider message: still one message.
    fake.queueMessage(msg);
    await h.sync();
    await h.runWorker();
    expect(await countWhere(pool, "public.messages where thread_id = $1", [thread!.id])).toBe(1);

    // Staff reply: explicit send -> queued job -> fake delivery -> message 'sent'.
    const { data: draft } = await client.rpc("messaging_mutate", {
      p_property_id: VOLCAN,
      p_action: "save_draft",
      p_idempotency_key: newKey("draft"),
      p_payload: { thread_id: thread!.id, body: "Sí, con gusto guardamos su equipaje. (ficticio)" },
    });
    const sendKey = newKey("send");
    const { data: sent, error } = await client.rpc("ota_message_send", {
      p_property_id: VOLCAN,
      p_idempotency_key: sendKey,
      p_draft_id: (draft as { draft_id: string }).draft_id,
      p_expected_revision: 1,
    });
    expect(error).toBeNull();
    expect(sent).toMatchObject({ outcome: "queued", channel: "booking", replayed: false });
    const replay = await client.rpc("ota_message_send", {
      p_property_id: VOLCAN,
      p_idempotency_key: sendKey,
      p_draft_id: (draft as { draft_id: string }).draft_id,
      p_expected_revision: 1,
    });
    expect(replay.data).toMatchObject({ replayed: true });
    await h.runWorker();
    expect(fake.sent).toEqual([
      expect.objectContaining({ conversationId: "conv-6006", hotelId: ACCOUNTS.booking }),
    ]);
    const { data: out } = await client
      .from("messages")
      .select("delivery_state, external_message_id")
      .eq("thread_id", thread!.id)
      .eq("direction", "outbound")
      .single();
    expect(out).toEqual({ delivery_state: "sent", external_message_id: fake.sent[0]!.messageId });
  });

  it("a lost send response goes to reconciliation, never a blind resend", async () => {
    await mapStandard("booking");
    const h = harness(pool, "booking", { url: fake.url, token: fake.token });
    fake.queueMessage({
      message_id: "m-7007",
      conversation: { conversation_id: "conv-7007" },
      content: "Hola (ficticio)",
      sender: { participant_type: "GUEST" },
      timestamp: iso(70),
    });
    await h.sync();
    await h.runWorker();
    const { client } = await owner();
    const { data: thread } = await client
      .from("message_threads")
      .select("id, guest_id")
      .eq("external_conversation_id", "conv-7007")
      .single();
    expect(thread!.guest_id).toBeNull(); // no reservation reference -> never auto-linked
    const { data: draft } = await client.rpc("messaging_mutate", {
      p_property_id: VOLCAN,
      p_action: "save_draft",
      p_idempotency_key: newKey("draft"),
      p_payload: { thread_id: thread!.id, body: "Respuesta ficticia" },
    });
    await client.rpc("ota_message_send", {
      p_property_id: VOLCAN,
      p_idempotency_key: newKey("send"),
      p_draft_id: (draft as { draft_id: string }).draft_id,
      p_expected_revision: 1,
    });
    fake.failNext("/properties/", "drop");
    await h.runWorker();
    const send = (await jobs(pool, "booking", "message.send"))[0]!;
    expect(send.state).toBe("needs_reconciliation");
    expect(send.attempts).toBe(1);
    const { data: out } = await client
      .from("messages")
      .select("delivery_state, error_code")
      .eq("thread_id", thread!.id)
      .eq("direction", "outbound")
      .single();
    expect(out).toEqual({ delivery_state: "queued", error_code: "provider_connection_lost" });
  });
});
