// Real local Supabase (Auth + PostgREST + Postgres). No mocks: every call goes through
// the user-scoped client, RLS and the create_reservation transaction.
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { addDays } from "@/contracts/dates";
import {
  LAGO,
  ROOMS,
  TYPES,
  USERS,
  VOLCAN,
  adminDb,
  anonClient,
  clearReservations,
  committed,
  count,
  futureNight,
  newKey,
  signedIn,
  stay,
} from "./helpers";

let db: pg.Pool;
let reception: Awaited<ReturnType<typeof signedIn>>;
let owner: Awaited<ReturnType<typeof signedIn>>;
let other: Awaited<ReturnType<typeof signedIn>>;

beforeAll(async () => {
  db = adminDb();
  [reception, owner, other] = await Promise.all([
    signedIn(USERS.reception),
    signedIn(USERS.owner),
    signedIn(USERS.otherReception),
  ]);
});

afterAll(async () => {
  await db?.end();
});

beforeEach(async () => {
  await clearReservations(db);
});

describe("access", () => {
  it("resolves role and property for each fixture user", () => {
    expect(reception.actor).toMatchObject({ role: "reception", property: { id: VOLCAN } });
    expect(owner.actor).toMatchObject({ role: "owner", property: { id: VOLCAN } });
    expect(other.actor).toMatchObject({ role: "reception", property: { id: LAGO } });
    expect(reception.actor.permissions.has("reservations.manage")).toBe(true);
    expect(reception.actor.permissions.has("finance.refund")).toBe(false);
    expect(owner.actor.permissions.has("finance.refund")).toBe(true);
  });
});

describe("create and read a reservation", () => {
  it("creates transactionally and is visible in detail and calendar", async () => {
    const arrival = futureNight(reception.actor, 0);
    const departure = addDays(arrival, 3);
    const created = await reception.service.createReservation({
      idempotencyKey: newKey("create"),
      source: "phone",
      notes: "Llega tarde (dato ficticio)",
      guest: { fullName: "Huésped Ficticio Uno", email: "uno@example.test" },
      items: [stay(TYPES.family, arrival, departure, { adults: 2, children: 1 })],
    });
    expect(created.status).toBe("ok");
    if (created.status !== "ok") return;
    expect(created.data.replayed).toBe(false);
    expect(created.data.code).toMatch(/^R-\d{6}$/);

    const detail = await reception.service.getReservation(created.data.reservationId);
    expect(detail.status).toBe("ok");
    if (detail.status !== "ok") return;
    expect(detail.data).toMatchObject({
      status: "confirmed",
      source: "phone",
      currency: "USD",
      guest: { fullName: "Huésped Ficticio Uno", email: "uno@example.test" },
    });
    expect(detail.data.items).toEqual([
      expect.objectContaining({
        arrival,
        departure,
        nights: 3,
        adults: 2,
        children: 1,
        assignedRoom: null,
      }),
    ]);

    const calendar = await reception.service.getCalendar({
      from: arrival,
      to: addDays(arrival, 7),
    });
    expect(calendar.status).toBe("ok");
    if (calendar.status !== "ok") return;
    expect(calendar.data.entries).toEqual([
      expect.objectContaining({ code: created.data.code, roomId: null, roomTypeId: TYPES.family }),
    ]);
    const family = calendar.data.roomTypes.find((t) => t.id === TYPES.family)!;
    expect(family.availability[arrival]).toBe(1);
    expect(family.availability[addDays(arrival, 3)]).toBe(2);

    expect(await committed(db, TYPES.family, arrival, departure)).toEqual({
      [arrival]: 1,
      [addDays(arrival, 1)]: 1,
      [addDays(arrival, 2)]: 1,
    });
    expect(await count(db, "folios")).toBe(1);
    const audit = await db.query("select action, actor_id from public.audit_events");
    expect(audit.rows).toEqual([
      { action: "reservation.created", actor_id: reception.actor.userId },
    ]);
  });

  it("returns the same reservation for a repeated idempotency key and rejects a reused key with new data", async () => {
    const arrival = futureNight(reception.actor, 10);
    const input = {
      idempotencyKey: newKey("idem"),
      guest: { fullName: "Huésped Repetido" },
      items: [stay(TYPES.standard, arrival, addDays(arrival, 2))],
    };
    const [first, second] = await Promise.all([
      reception.service.createReservation(input),
      reception.service.createReservation(input),
    ]);
    expect(first.status).toBe("ok");
    expect(second.status).toBe("ok");
    if (first.status !== "ok" || second.status !== "ok") return;
    expect(second.data.reservationId).toBe(first.data.reservationId);
    expect([first.data.replayed, second.data.replayed].sort()).toEqual([false, true]);
    expect(await count(db, "reservations")).toBe(1);
    expect(await committed(db, TYPES.standard, arrival, addDays(arrival, 2))).toEqual({
      [arrival]: 1,
      [addDays(arrival, 1)]: 1,
    });

    const changed = await reception.service.createReservation({
      ...input,
      guest: { fullName: "Otra Persona" },
    });
    expect(changed).toMatchObject({ status: "conflict", code: "idempotency_key_reused" });
  });
});

describe("inventory conflicts against the real database", () => {
  it("rejects a booking for the last unit when it is already taken", async () => {
    const arrival = futureNight(reception.actor, 20);
    const departure = addDays(arrival, 2);
    const first = await reception.service.createReservation({
      idempotencyKey: newKey("suite-a"),
      guest: { fullName: "Primera Suite" },
      items: [stay(TYPES.suite, arrival, departure)],
    });
    expect(first.status).toBe("ok");

    const second = await owner.service.createReservation({
      idempotencyKey: newKey("suite-b"),
      guest: { fullName: "Segunda Suite" },
      items: [stay(TYPES.suite, addDays(arrival, 1), addDays(arrival, 3))],
    });
    expect(second).toMatchObject({ status: "conflict", code: "inventory_unavailable" });
    if (second.status === "conflict") {
      expect(second.message).toMatch(/No hay disponibilidad/);
      expect(second.details).toEqual([
        expect.objectContaining({ night: addDays(arrival, 1), available: 0, requested: 1 }),
      ]);
    }
    expect(await count(db, "reservations")).toBe(1);
    expect(await count(db, "guests")).toBe(1);
    expect(await committed(db, TYPES.suite, arrival, addDays(arrival, 3))).toEqual({
      [arrival]: 1,
      [addDays(arrival, 1)]: 1,
      [addDays(arrival, 2)]: 0,
    });
  });

  it("allows same-day turnover: departure on another booking's arrival date", async () => {
    const day = futureNight(reception.actor, 30);
    const before = await reception.service.createReservation({
      idempotencyKey: newKey("turn-a"),
      guest: { fullName: "Sale el día D" },
      items: [stay(TYPES.suite, addDays(day, -2), day)],
    });
    const after = await reception.service.createReservation({
      idempotencyKey: newKey("turn-b"),
      guest: { fullName: "Llega el día D" },
      items: [stay(TYPES.suite, day, addDays(day, 2))],
    });
    expect(before.status).toBe("ok");
    expect(after.status).toBe("ok");
  });

  it("lets exactly one of two simultaneous last-unit requests succeed (repeated rounds)", async () => {
    for (let round = 0; round < 5; round += 1) {
      const arrival = futureNight(reception.actor, 40 + round * 5);
      const departure = addDays(arrival, 2);
      const results = await Promise.all(
        [reception, owner].map((who, i) =>
          who.service.createReservation({
            idempotencyKey: newKey(`race-${round}-${i}`),
            guest: { fullName: `Carrera ${round}-${i}` },
            items: [stay(TYPES.suite, arrival, departure)],
          }),
        ),
      );
      const statuses = results.map((r) => r.status).sort();
      expect(statuses).toEqual(["conflict", "ok"]);
      expect(await committed(db, TYPES.suite, arrival, departure)).toEqual({
        [arrival]: 1,
        [addDays(arrival, 1)]: 1,
      });
    }
  });

  it("caps six simultaneous requests at the three standard rooms", async () => {
    const arrival = futureNight(reception.actor, 80);
    const departure = addDays(arrival, 1);
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        (i % 2 ? owner : reception).service.createReservation({
          idempotencyKey: newKey(`std-race-${i}`),
          guest: { fullName: `Estándar ${i}` },
          items: [stay(TYPES.standard, arrival, departure)],
        }),
      ),
    );
    expect(results.filter((r) => r.status === "ok")).toHaveLength(3);
    expect(results.filter((r) => r.status === "conflict")).toHaveLength(3);
    expect(await committed(db, TYPES.standard, arrival, departure)).toEqual({ [arrival]: 3 });
  });

  it("rolls back every item when one item of a multi-room booking conflicts", async () => {
    const arrival = futureNight(reception.actor, 90);
    const departure = addDays(arrival, 2);
    const blocker = await reception.service.createReservation({
      idempotencyKey: newKey("multi-blocker"),
      guest: { fullName: "Ocupa la suite" },
      items: [stay(TYPES.suite, arrival, departure)],
    });
    expect(blocker.status).toBe("ok");

    const multi = await reception.service.createReservation({
      idempotencyKey: newKey("multi"),
      guest: { fullName: "Grupo Ficticio" },
      items: [stay(TYPES.standard, arrival, departure), stay(TYPES.suite, arrival, departure)],
    });
    expect(multi).toMatchObject({ status: "conflict", code: "inventory_unavailable" });
    expect(await count(db, "reservations")).toBe(1);
    expect(await count(db, "stay_items")).toBe(1);
    expect(await count(db, "guests")).toBe(1);
    expect(await committed(db, TYPES.standard, arrival, departure)).toEqual({
      [arrival]: 0,
      [addDays(arrival, 1)]: 0,
    });
  });

  it("rejects an overlapping assignment of the same physical room and leaves no partial booking", async () => {
    const arrival = futureNight(reception.actor, 100);
    const first = await reception.service.createReservation({
      idempotencyKey: newKey("room-a"),
      guest: { fullName: "En la 101" },
      items: [stay(TYPES.standard, arrival, addDays(arrival, 3), { roomId: ROOMS.std101 })],
    });
    expect(first.status).toBe("ok");

    const clash = await reception.service.createReservation({
      idempotencyKey: newKey("room-b"),
      guest: { fullName: "También quiere la 101" },
      items: [
        stay(TYPES.standard, addDays(arrival, 2), addDays(arrival, 4), { roomId: ROOMS.std101 }),
      ],
    });
    expect(clash).toMatchObject({ status: "conflict", code: "room_unavailable" });
    expect(await count(db, "reservations")).toBe(1);
    expect(await committed(db, TYPES.standard, arrival, addDays(arrival, 4))).toEqual({
      [arrival]: 1,
      [addDays(arrival, 1)]: 1,
      [addDays(arrival, 2)]: 1,
      [addDays(arrival, 3)]: 0,
    });

    // Same room starting on the first stay's departure date is fine.
    const turnover = await reception.service.createReservation({
      idempotencyKey: newKey("room-c"),
      guest: { fullName: "Entra al salir" },
      items: [
        stay(TYPES.standard, addDays(arrival, 3), addDays(arrival, 5), { roomId: ROOMS.std101 }),
      ],
    });
    expect(turnover.status).toBe("ok");
  });

  it("handles stays that cross a year boundary", async () => {
    const base = futureNight(reception.actor, 0);
    const year = Number(base.slice(0, 4)) + 1;
    const arrival = `${year}-12-30` as typeof base;
    const result = await reception.service.createReservation({
      idempotencyKey: newKey("new-year"),
      guest: { fullName: "Año Nuevo" },
      items: [stay(TYPES.family, arrival, `${year + 1}-01-02` as typeof base)],
    });
    expect(result.status).toBe("ok");
    expect(
      Object.keys(await committed(db, TYPES.family, arrival, `${year + 1}-01-02` as typeof base)),
    ).toEqual([`${year}-12-30`, `${year}-12-31`, `${year + 1}-01-01`]);
  });
});

describe("server-side validation (bypassing the form schema)", () => {
  const rpc = (overrides: Record<string, unknown>, item: Record<string, unknown>) =>
    reception.client.rpc("create_reservation", {
      p_property_id: VOLCAN,
      p_idempotency_key: newKey("raw"),
      p_guest: { full_name: "Validación" },
      p_items: [{ room_type_id: TYPES.standard, adults: 1, children: 0, ...item }],
      ...overrides,
    });

  it("rejects invalid dates, occupancy, past arrivals and foreign rooms", async () => {
    const arrival = futureNight(reception.actor, 120);
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ arrival, departure: arrival }, "departure_not_after_arrival"],
      [{ arrival, departure: addDays(arrival, 1), adults: 2, children: 1 }, "occupancy_exceeded"],
      [{ arrival: "2020-01-01", departure: "2020-01-03" }, "arrival_in_past"],
      [{ arrival, departure: addDays(arrival, 1), room_id: ROOMS.family1 }, "room_invalid"],
      [{ arrival: "2027-02-30", departure: "2027-03-02" }, "item_malformed"],
    ];
    for (const [item, reason] of cases) {
      const { error } = await rpc({}, item);
      expect(error, reason).toMatchObject({ code: "PT422", details: reason });
    }
    expect(await count(db, "reservations")).toBe(0);
    expect(await count(db, "inventory_nights")).toBe(0);
  });
});

describe("authorization and isolation", () => {
  it("denies booking into another property even with valid IDs", async () => {
    const arrival = futureNight(other.actor, 130);
    const { error } = await other.client.rpc("create_reservation", {
      p_property_id: VOLCAN,
      p_idempotency_key: newKey("cross"),
      p_guest: { full_name: "Intruso" },
      p_items: [
        { room_type_id: TYPES.standard, arrival, departure: addDays(arrival, 1), adults: 1 },
      ],
    });
    expect(error).toMatchObject({ code: "PT403", message: "permission_denied" });
    expect(await count(db, "reservations")).toBe(0);
  });

  it("hides another property's reservations and allows reads only to members", async () => {
    const arrival = futureNight(reception.actor, 140);
    const created = await reception.service.createReservation({
      idempotencyKey: newKey("hidden"),
      guest: { fullName: "Solo Volcán" },
      items: [stay(TYPES.standard, arrival, addDays(arrival, 1))],
    });
    expect(created.status).toBe("ok");

    const foreign = await other.client.from("reservations").select("id");
    expect(foreign.error).toBeNull();
    expect(foreign.data).toEqual([]);
    const foreignGuests = await other.client.from("guests").select("id");
    expect(foreignGuests.data).toEqual([]);
    const foreignProperty = await other.client.from("properties").select("id");
    expect(foreignProperty.data).toEqual([{ id: LAGO }]);

    const anon = anonClient();
    const anonRead = await anon.from("reservations").select("id");
    expect(anonRead.error?.code).toBe("42501");
    const anonRpc = await anon.rpc("create_reservation", {
      p_property_id: VOLCAN,
      p_idempotency_key: newKey("anon"),
      p_guest: { full_name: "Anónimo" },
      p_items: [],
    });
    expect(anonRpc.error?.code).toBe("42501");
  });

  it("blocks direct table writes that would bypass the transactional function", async () => {
    const insert = await reception.client.from("inventory_nights").insert({
      property_id: VOLCAN,
      room_type_id: TYPES.suite,
      night: futureNight(reception.actor, 150),
      capacity: 99,
    });
    expect(insert.error?.code).toBe("42501");
    const promote = await reception.client
      .from("memberships")
      .update({ role: "owner" })
      .eq("user_id", reception.actor.userId);
    expect(promote.error?.code).toBe("42501");
    const { rows } = await db.query("select role from public.memberships where user_id = $1", [
      reception.actor.userId,
    ]);
    expect(rows).toEqual([{ role: "reception" }]);
  });

  it("shows audit events to the owner but not to reception", async () => {
    const arrival = futureNight(reception.actor, 160);
    await reception.service.createReservation({
      idempotencyKey: newKey("audit"),
      guest: { fullName: "Auditado" },
      items: [stay(TYPES.standard, arrival, addDays(arrival, 1))],
    });
    const asReception = await reception.client.from("audit_events").select("action");
    const asOwner = await owner.client.from("audit_events").select("action");
    expect(asReception.data).toEqual([]);
    expect(asOwner.data).toEqual([{ action: "reservation.created" }]);
  });

  it("rejects requests after sign-out", async () => {
    const temp = await signedIn(USERS.reception);
    await temp.client.auth.signOut();
    const read = await temp.client.from("reservations").select("id");
    expect(read.error?.code).toBe("42501");
  });
});
