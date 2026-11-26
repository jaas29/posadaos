// P15 REAL-DB EVIDENCE against this slot's local database and the Expedia FAKE server
// (tests/fixtures/ota/expedia-fake.ts, ASSUMED wire shapes). Fictional data only; nothing
// contacts Expedia and nothing here is provider certification or eligibility evidence.
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { readOtaRuntime } from "@/modules/channels/ota";
import {
  startFakeExpedia,
  type FakeExpedia,
  type FakeExpediaReservation,
} from "../fixtures/ota/expedia-fake";
import { xmlElements } from "../fixtures/ota/fake-http";
import { TYPES, VOLCAN, newKey } from "./helpers";
import {
  ACCOUNTS,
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
let fake: FakeExpedia;

const iso = (minutes: number) => new Date(Date.UTC(2026, 10, 2, 9, minutes)).toISOString();

function stay(
  id: string,
  status: FakeExpediaReservation["status"],
  minutes: number,
  arrival = night(4),
  departure = night(6),
  adults = 2,
): FakeExpediaReservation {
  return {
    id,
    status,
    lastUpdatedDateTime: iso(minutes),
    primaryGuest: { firstName: "Mateo", lastName: "Ficticio", emailAddress: "mateo@viajero.test" },
    checkInDate: arrival,
    checkOutDate: departure,
    roomTypeId: "EXP-STD",
    ratePlanId: "EXP-BAR",
    adultCount: adults,
    totalAmount: { amount: "199.90", currencyCode: "USD" },
  };
}

beforeAll(async () => {
  pool = otaPool();
  fake = await startFakeExpedia();
});
afterAll(async () => {
  await fake.close();
  await pool.end();
});
beforeEach(async () => {
  await resetOta(pool);
  fake.reset();
});

const configured = () => harness(pool, "expedia", { url: fake.url, token: fake.token });

describe("Expedia without access (unconfigured)", () => {
  it("states needs-access and parks work without attempts", async () => {
    const runtime = readOtaRuntime("expedia", {});
    expect(runtime.state === "unconfigured" && runtime.message).toMatch(/needs-access/);
    await mapStandard("expedia", "EXP-STD", "EXP-BAR");
    const h = harness(pool, "expedia", null);
    await h.sync();
    await h.runWorker();
    const all = await jobs(pool, "expedia");
    expect(all).toHaveLength(3);
    expect(all.every((j) => j.state === "parked" && j.attempts === 0)).toBe(true);
    expect(fake.requests).toHaveLength(0);
  });
});

describe("Expedia ARI push", () => {
  it("coalesces a burst and publishes exact decimal rates", async () => {
    await mapStandard("expedia", "EXP-STD", "EXP-BAR");
    const h = configured();
    for (const amount of ["9000", "9100", "9250"]) await changeRate(night(2), night(3), amount);
    await h.sync();
    await changeRate(night(2), night(3), "9999");
    await h.sync();
    expect((await jobs(pool, "expedia", "rates.publish")).map((j) => j.state)).toEqual([
      "superseded",
      "pending",
    ]);
    await h.runWorker();
    const posts = fake.arPosts();
    expect(posts).toHaveLength(3); // inventory, restrictions, latest rates only
    const rate = posts.find((p) => p.includes("PerOccupancy"))!;
    expect(xmlElements(rate, "PerOccupancy")[0]).toMatchObject({ rate: "99.99" });
    expect(xmlElements(rate, "Rate")[0]).toEqual({ currency: "USD" });
    const inventory = posts.find((p) => p.includes("totalInventoryAvailable"))!;
    expect(xmlElements(inventory, "Inventory")[0]).toEqual({ totalInventoryAvailable: "3" });
  });

  it("an inventory change from a direct booking republishes availability", async () => {
    await mapStandard("expedia", "EXP-STD", "EXP-BAR");
    const h = configured();
    await h.sync();
    await h.runWorker();
    await fillStandard(night(1), night(2));
    const second = await h.sync();
    expect(second.ari).toEqual({ enqueued: 1, unchanged: 2 });
    await h.runWorker();
    const last = fake.arPosts().at(-1)!;
    const ranges = xmlElements(last, "DateRange");
    const inventories = xmlElements(last, "Inventory");
    const sold = ranges.findIndex((r) => r.from === night(1));
    expect(inventories[sold]).toEqual({ totalInventoryAvailable: "0" });
  });
});

describe("Expedia reservations", () => {
  it("creates (and confirms back), modifies and cancels with the external id kept", async () => {
    await mapStandard("expedia", "EXP-STD", "EXP-BAR");
    const h = configured();
    fake.queueReservation(stay("EXP-900", "BOOKED", 1));
    await h.sync();
    await h.runWorker();
    const created = await reservationByExternal(pool, "expedia", "EXP-900");
    expect(created).toMatchObject({
      status: "confirmed",
      source: "expedia",
      source_reference: "EXP-900",
    });
    // P15: the confirmation code was queued in the reservation transaction and delivered.
    expect(fake.confirmations).toEqual([
      { propertyId: ACCOUNTS.expedia, reservationId: "EXP-900", confirmationCode: created!.code },
    ]);
    const { rows } = await pool.query(
      `select reported_total_minor, reported_currency from public.ota_reservation_links where external_reservation_id = 'EXP-900'`,
    );
    expect(rows[0]).toEqual({ reported_total_minor: "19990", reported_currency: "USD" });
    expect(await countWhere(pool, "public.financial_entries")).toBe(0);

    fake.queueReservation(stay("EXP-900", "MODIFIED", 2, night(4), night(6), 1));
    await h.sync();
    await h.runWorker();
    const modified = await reservationByExternal(pool, "expedia", "EXP-900");
    expect(modified!.items).toEqual([
      { type: TYPES.standard, arrival: night(4), departure: night(6), adults: 1 },
    ]);
    expect(modified!.revision).toBe(created!.revision + 1);

    fake.queueReservation(stay("EXP-900", "CANCELLED", 3));
    await h.sync();
    await h.runWorker();
    expect((await reservationByExternal(pool, "expedia", "EXP-900"))!.status).toBe("cancelled");
    // Still exactly one confirmation job for the booking.
    expect(await jobs(pool, "expedia", "reservation.confirm")).toHaveLength(1);
  });

  it("a restart re-pull (cursor lost) creates no duplicate", async () => {
    await mapStandard("expedia", "EXP-STD", "EXP-BAR");
    fake.queueReservation(stay("EXP-901", "BOOKED", 5));
    await configured().sync();
    // New process, cursor lost: the same booking is pulled again.
    const restarted = configured();
    await restarted.sync();
    await restarted.runWorker();
    expect(await countWhere(pool, "public.reservations where source_reference = 'EXP-901'")).toBe(
      1,
    );
    expect(await jobs(pool, "expedia", "ota.reservation.notify")).toHaveLength(1);
  });

  it("an overbooking is retained as an open conflict, never written or dropped", async () => {
    await mapStandard("expedia", "EXP-STD", "EXP-BAR");
    await fillStandard(night(4), night(6));
    const h = configured();
    fake.queueReservation(stay("EXP-902", "BOOKED", 6));
    await h.sync();
    await h.runWorker();
    expect(await reservationByExternal(pool, "expedia", "EXP-902")).toBeUndefined();
    expect(
      await countWhere(
        pool,
        "public.ota_reservation_conflicts where provider = 'expedia' and kind = 'overbooking' and status = 'open'",
      ),
    ).toBe(1);
    expect(await jobs(pool, "expedia", "reservation.confirm")).toHaveLength(0);
    // The provider then cancels it: the open conflict resolves itself, still nothing written.
    fake.queueReservation(stay("EXP-902", "CANCELLED", 7));
    await h.sync();
    await h.runWorker();
    const { rows } = await pool.query(
      `select status, resolution from public.ota_reservation_conflicts where external_reservation_id = 'EXP-902'`,
    );
    expect(rows[0]).toEqual({ status: "resolved", resolution: "cancelled_by_provider" });
  });
});

describe("Expedia messages", () => {
  it("ingests a traveler message into the stay's thread and delivers a staff reply", async () => {
    await mapStandard("expedia", "EXP-STD", "EXP-BAR");
    const h = configured();
    fake.queueReservation(stay("EXP-903", "BOOKED", 8));
    await h.sync();
    await h.runWorker();
    fake.queueMessage({
      id: "emsg-in-1",
      threadId: "thr-903",
      reservationId: "EXP-903",
      body: "¿Hay parqueo? (ficticio)",
      senderRole: "TRAVELER",
      senderName: "Mateo Ficticio",
      sentDateTime: iso(9),
    });
    await h.sync();
    await h.runWorker();
    const res = await reservationByExternal(pool, "expedia", "EXP-903");
    const { client } = await owner();
    const { data: thread } = await client
      .from("message_threads")
      .select("id, channel, reservation_id")
      .eq("external_conversation_id", "thr-903")
      .single();
    expect(thread).toMatchObject({ channel: "expedia", reservation_id: res!.id });
    const { data: draft } = await client.rpc("messaging_mutate", {
      p_property_id: VOLCAN,
      p_action: "save_draft",
      p_idempotency_key: newKey("draft"),
      p_payload: { thread_id: thread!.id, body: "Sí, el parqueo es gratuito. (ficticio)" },
    });
    const { data: sent } = await client.rpc("ota_message_send", {
      p_property_id: VOLCAN,
      p_idempotency_key: newKey("send"),
      p_draft_id: (draft as { draft_id: string }).draft_id,
      p_expected_revision: 1,
    });
    expect(sent).toMatchObject({ outcome: "queued", channel: "expedia" });
    await h.runWorker();
    expect(fake.sent).toEqual([
      expect.objectContaining({ threadId: "thr-903", propertyId: ACCOUNTS.expedia }),
    ]);
    const { data: out } = await client
      .from("messages")
      .select("delivery_state")
      .eq("thread_id", thread!.id)
      .eq("direction", "outbound")
      .single();
    expect(out).toEqual({ delivery_state: "sent" });
  });

  it("without an enabled account the send records channel_unavailable and keeps the draft", async () => {
    await pool.query(
      `insert into public.message_threads (property_id, channel, external_conversation_id) values ($1, 'expedia', 'thr-sin-cuenta')`,
      [VOLCAN],
    );
    await pool.query(
      `update public.channel_accounts set enabled = false where property_id = $1 and channel = 'expedia'`,
      [VOLCAN],
    );
    const { client } = await owner();
    const { data: thread } = await client
      .from("message_threads")
      .select("id")
      .eq("external_conversation_id", "thr-sin-cuenta")
      .single();
    const { data: draft } = await client.rpc("messaging_mutate", {
      p_property_id: VOLCAN,
      p_action: "save_draft",
      p_idempotency_key: newKey("draft"),
      p_payload: { thread_id: thread!.id, body: "Borrador ficticio" },
    });
    const { data } = await client.rpc("ota_message_send", {
      p_property_id: VOLCAN,
      p_idempotency_key: newKey("send"),
      p_draft_id: (draft as { draft_id: string }).draft_id,
      p_expected_revision: 1,
    });
    expect(data).toMatchObject({ outcome: "channel_unavailable", channel: "expedia" });
    expect(await jobs(pool, "expedia", "message.send")).toHaveLength(0);
    const { data: d } = await client
      .from("message_drafts")
      .select("status")
      .eq("id", (draft as { draft_id: string }).draft_id)
      .single();
    expect(d).toEqual({ status: "active" });
  });
});
