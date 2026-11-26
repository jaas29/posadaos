import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { addDays, type LocalDate } from "@/contracts/dates";
import type { ReservationDetail, ReservationMutationInput } from "@/contracts/reservations";
import type { OperationResult } from "@/contracts/result";
import type { Json } from "@/platform/supabase/database.types";
import { createReservationService } from "@/modules/reservations";
import {
  adminDb,
  anonClient,
  clearReservations,
  committed,
  count,
  futureNight,
  newKey,
  ROOMS,
  signedIn,
  stay,
  TYPES,
  USERS,
  VOLCAN,
} from "./helpers";

const db = adminDb();
let reception: Awaited<ReturnType<typeof signedIn>>;
let owner: Awaited<ReturnType<typeof signedIn>>;
let other: Awaited<ReturnType<typeof signedIn>>;
const std102 = "30000000-0000-4000-8000-000000000002";
const std103 = "30000000-0000-4000-8000-000000000003";
function ok<T>(result: OperationResult<T>): T {
  expect(result.status, JSON.stringify(result)).toBe("ok");
  if (result.status !== "ok") throw new Error(JSON.stringify(result));
  return result.data;
}
function meta(r: ReservationDetail, label = "mutation"): ReservationMutationInput {
  return {
    reservationId: r.id,
    expectedRevision: r.revision,
    idempotencyKey: newKey(label),
    reason: "Solicitud humana de prueba",
  };
}
async function booking(type: string = TYPES.standard, roomId?: string, offset = 0) {
  const arrival = futureNight(reception.actor, offset);
  const input = {
    idempotencyKey: newKey("create"),
    source: "phone" as const,
    guest: {
      fullName: "Persona Sintética",
      email: "persona@example.test",
      phone: "+506 0000 1234",
    },
    items: [stay(type, arrival, addDays(arrival, 3), { roomId })],
  };
  const created = ok(await reception.service.createReservation(input));
  return { r: ok(await reception.service.getReservation(created.reservationId)), input };
}
async function expire(id: string) {
  // Advancing a stored expiry substitutes waiting in real time, never client 'now'.
  await db.query(
    "update public.reservations set hold_expires_at=clock_timestamp()-interval '1 second' where id=$1",
    [id],
  );
}
async function counters(type: string, night: LocalDate) {
  const result = await db.query(
    "select capacity,committed,blocked from public.inventory_nights where room_type_id=$1 and night=$2",
    [type, night],
  );
  return result.rows[0];
}
beforeAll(async () => {
  [reception, owner, other] = await Promise.all([
    signedIn(USERS.reception),
    signedIn(USERS.owner),
    signedIn(USERS.otherReception),
  ]);
});
beforeEach(async () => {
  await clearReservations(db);
});
afterAll(async () => {
  await clearReservations(db);
  await db.end();
});

describe("P02 full-item changes and immutable evidence", () => {
  it("retains item/source IDs, archives removed items and old assignments, and never rewrites the folio on change/cancel", async () => {
    const arrival = futureNight(reception.actor, 1),
      departure = addDays(arrival, 3);
    const created = ok(
      await reception.service.createReservation({
        idempotencyKey: newKey("multi"),
        source: "import",
        guest: { fullName: "Grupo Sintético" },
        items: [
          stay(TYPES.standard, arrival, departure, { roomId: ROOMS.std101 }),
          stay(TYPES.family, arrival, departure),
        ],
      }),
    );
    const r = ok(await reception.service.getReservation(created.reservationId));
    await db.query(
      "update public.reservations set source_reference='synthetic-original-0007' where id=$1",
      [r.id],
    );
    await db.query(
      `insert into public.financial_entries(property_id,folio_id,kind,amount_minor,currency,description,source,source_reference)
      select property_id,id,'payment',12500,currency,'Evidencia histórica sintética','import','synthetic-payment-7' from public.folios where reservation_id=$1`,
      [r.id],
    );
    const financialBefore = (await db.query("select * from public.financial_entries")).rows;
    const retained = r.items.find((i) => i.roomTypeId === TYPES.standard)!,
      removed = r.items.find((i) => i.roomTypeId === TYPES.family)!;
    const change = {
      ...meta(r),
      notes: "Cambio revisado",
      items: [
        { ...stay(TYPES.standard, addDays(arrival, 1), addDays(departure, 1)), id: retained.id },
        stay(TYPES.suite, arrival, departure),
      ],
    };
    const changed = ok(await reception.service.changeReservation(change));
    expect(changed.revision).toBe(2);
    const detail = ok(await reception.service.getReservation(r.id));
    expect(detail.items).toHaveLength(2);
    expect(detail.items.some((i) => i.id === retained.id)).toBe(true);
    expect(detail.items.some((i) => i.id === removed.id)).toBe(false);
    expect(
      (await db.query("select removed_at from public.stay_items where id=$1", [removed.id])).rows[0]
        .removed_at,
    ).not.toBeNull();
    expect(
      (
        await db.query("select source_reference,source from public.reservations where id=$1", [
          r.id,
        ])
      ).rows[0],
    ).toEqual({ source_reference: "synthetic-original-0007", source: "import" });
    const cancelled = ok(await reception.service.cancelReservation(meta(detail, "cancel")));
    expect(cancelled.revision).toBe(3);
    expect(ok(await reception.service.getReservation(r.id)).status).toBe("cancelled");
    expect((await db.query("select * from public.financial_entries")).rows).toEqual(
      financialBefore,
    );
    expect(await count(db, "folios")).toBe(1);
    expect(await count(db, "guests")).toBe(1);
    expect(await committed(db, TYPES.suite, arrival, departure)).toEqual({
      [arrival]: 0,
      [addDays(arrival, 1)]: 0,
      [addDays(arrival, 2)]: 0,
    });
    const audit = (
      await db.query("select details from public.audit_events where action='reservation.change'")
    ).rows[0].details;
    expect(audit.before.items.map((i: { item: { id: string } }) => i.item.id)).toContain(
      removed.id,
    );
    expect(
      audit.before.items.find((i: { item: { id: string } }) => i.item.id === retained.id).item
        .arrival,
    ).toBe(arrival);
    expect(audit.after.reservation.revision).toBe(2);
    expect(
      ok(
        await reception.service.createReservation({
          idempotencyKey: newKey("replacement"),
          guest: { fullName: "Siguiente" },
          items: [stay(TYPES.suite, arrival, departure)],
        }),
      ).replayed,
    ).toBe(false);
  });

  it("replays durable mutation receipts after later revisions and rejects key reuse/stale edits", async () => {
    const { r, input } = await booking();
    const change = {
      ...meta(r),
      items: [{ ...input.items[0]!, id: r.items[0]!.id }],
      notes: "Primera edición",
    };
    const [a, b] = await Promise.all([
      reception.service.changeReservation(change),
      owner.service.changeReservation(change),
    ]);
    expect([ok(a).replayed, ok(b).replayed].sort()).toEqual([false, true]);
    const detail = ok(await reception.service.getReservation(r.id));
    const cancellation = meta(detail, "cancel");
    ok(await reception.service.cancelReservation(cancellation));
    expect(ok(await reception.service.changeReservation(change))).toMatchObject({
      revision: 2,
      replayed: true,
    });
    expect(ok(await reception.service.cancelReservation(cancellation))).toMatchObject({
      revision: 3,
      replayed: true,
    });
    expect(
      await reception.service.changeReservation({ ...change, notes: "Otra edición" }),
    ).toMatchObject({ status: "conflict", code: "idempotency_key_reused" });
    expect(
      await reception.service.cancelReservation({ ...meta(r), expectedRevision: 1 }),
    ).toMatchObject({ status: "conflict", code: "stale_revision" });
    expect(
      await reception.service.cancelReservation({
        ...meta(detail),
        idempotencyKey: input.idempotencyKey,
      }),
    ).toMatchObject({ status: "conflict", code: "idempotency_key_reused" });
    expect(ok(await reception.service.createReservation(input))).toMatchObject({
      reservationId: r.id,
      replayed: true,
    });
    expect(await count(db, "reservation_requests")).toBe(3);
    expect(await count(db, "audit_events")).toBe(3);
  });

  it("rolls back a full multi-item change when the final physical allocation conflicts", async () => {
    const { r, input } = await booking(TYPES.standard, ROOMS.std101);
    await booking(TYPES.standard, std102);
    const tables = [
      "reservations",
      "stay_items",
      "room_assignments",
      "inventory_nights",
      "guests",
      "folios",
      "audit_events",
      "reservation_requests",
    ];
    const before = await Promise.all(
      tables.map(
        async (t) =>
          (await db.query(`select to_jsonb(t) v from public.${t} t order by to_jsonb(t)::text`))
            .rows,
      ),
    );
    const result = await reception.service.changeReservation({
      ...meta(r),
      notes: "No debe guardarse",
      items: [
        {
          ...input.items[0]!,
          id: r.items[0]!.id,
          roomId: undefined,
          departure: addDays(input.items[0]!.departure, 1),
        },
        stay(TYPES.standard, input.items[0]!.arrival, input.items[0]!.departure, {
          roomId: std102,
        }),
      ],
    });
    expect(result).toMatchObject({ status: "conflict", code: "room_unavailable" });
    const after = await Promise.all(
      tables.map(
        async (t) =>
          (await db.query(`select to_jsonb(t) v from public.${t} t order by to_jsonb(t)::text`))
            .rows,
      ),
    );
    expect(after).toEqual(before);
  });
});

describe("P02 allocation partitions and conflicting mutations", () => {
  it("partitions a stay into assigned/unassigned/moved segments without double consumption and retains old allocation history", async () => {
    const { r } = await booking();
    const item = r.items[0]!,
      arrival = item.arrival,
      departure = item.departure;
    const request = {
      ...meta(r),
      stayItemId: item.id,
      segments: [
        { roomId: ROOMS.std101, arrival, departure: addDays(arrival, 1) },
        { roomId: null, arrival: addDays(arrival, 1), departure: addDays(arrival, 2) },
        { roomId: std102, arrival: addDays(arrival, 2), departure },
      ],
    };
    ok(await reception.service.assignReservation(request));
    const detail = ok(await reception.service.getReservation(r.id));
    expect(detail.items[0]!.assignedRoom).toBeNull();
    expect(detail.items[0]!.assignments).toEqual(request.segments);
    expect(await committed(db, TYPES.standard, arrival, departure)).toEqual({
      [arrival]: 1,
      [addDays(arrival, 1)]: 1,
      [addDays(arrival, 2)]: 1,
    });
    expect(
      (
        await db.query(
          "select count(*)::int n from public.room_assignments where released_at is not null",
        )
      ).rows[0].n,
    ).toBe(1);
    expect(
      ok(await reception.service.getCalendar({ from: arrival, to: departure })).entries,
    ).toHaveLength(3);
    const middle = ok(
      await reception.service.getCalendar({ from: addDays(arrival, 1), to: addDays(arrival, 2) }),
    );
    expect(middle.entries).toHaveLength(1);
    expect(middle.entries[0]?.roomId).toBeNull();
    expect(ok(await reception.service.assignReservation(request)).replayed).toBe(true);
    ok(
      await reception.service.assignReservation({
        ...meta(detail),
        stayItemId: item.id,
        segments: [{ roomId: null, arrival, departure }],
      }),
    );
    expect(ok(await reception.service.getReservation(r.id)).items[0]!.assignments).toEqual([
      { roomId: null, arrival, departure },
    ]);
  });
  it("rejects gaps, reversed order, foreign rooms and truncated partitions atomically", async () => {
    const { r } = await booking(TYPES.standard, ROOMS.std101);
    const item = r.items[0]!;
    const segments = [
      [{ roomId: std102, arrival: addDays(item.arrival, 1), departure: item.departure }],
      [{ roomId: std102, arrival: item.arrival, departure: addDays(item.departure, -1) }],
      [{ roomId: ROOMS.family1, arrival: item.arrival, departure: item.departure }],
      [
        { roomId: std102, arrival: item.arrival, departure: addDays(item.arrival, 2) },
        { roomId: null, arrival: addDays(item.arrival, 1), departure: item.departure },
      ],
    ];
    for (const partition of segments) {
      expect(
        (
          await reception.service.assignReservation({
            ...meta(r),
            stayItemId: item.id,
            segments: partition,
          })
        ).status,
      ).toBe("validation");
      expect(ok(await reception.service.getReservation(r.id))).toEqual(r);
    }
    expect(await count(db, "room_assignments")).toBe(1);
    expect(await count(db, "audit_events")).toBe(1);
  });
  it("serializes two date/type changes competing for the last unit", async () => {
    const first = await booking(TYPES.standard, undefined, 10),
      second = await booking(TYPES.family, undefined, 10);
    const arrival = first.r.items[0]!.arrival,
      departure = first.r.items[0]!.departure;
    const result = await Promise.all(
      [first, second].map(({ r }) =>
        reception.service.changeReservation({
          ...meta(r),
          items: [{ ...stay(TYPES.suite, arrival, departure), id: r.items[0]!.id }],
        }),
      ),
    );
    expect(result.map((r) => r.status).sort()).toEqual(["conflict", "ok"]);
    expect(await counters(TYPES.suite, arrival)).toMatchObject({ committed: 1 });
  });
  it("rejects one of two simultaneous revisions and one of two simultaneous room assignments", async () => {
    const { r, input } = await booking();
    const result = await Promise.all([
      reception.service.changeReservation({
        ...meta(r),
        items: [{ ...input.items[0]!, id: r.items[0]!.id }],
        notes: "Nuevo texto",
      }),
      owner.service.cancelReservation(meta(r)),
    ]);
    expect(result.map((r) => r.status).sort()).toEqual(["conflict", "ok"]);
    expect(result.find((r) => r.status === "conflict")).toMatchObject({ code: "stale_revision" });
    const a = await booking(TYPES.standard, undefined, 20),
      b = await booking(TYPES.standard, undefined, 20);
    const assignments = await Promise.all(
      [a, b].map(({ r }) =>
        reception.service.assignReservation({
          ...meta(r),
          stayItemId: r.items[0]!.id,
          segments: [
            {
              roomId: ROOMS.std101,
              arrival: r.items[0]!.arrival,
              departure: r.items[0]!.departure,
            },
          ],
        }),
      ),
    );
    expect(assignments.map((r) => r.status).sort()).toEqual(["conflict", "ok"]);
    expect(assignments.find((r) => r.status === "conflict")).toMatchObject({
      code: "room_unavailable",
    });
    expect(await counters(TYPES.standard, a.r.items[0]!.arrival)).toMatchObject({ committed: 2 });
  });
});

describe("P02 inventory block identity and configuration consistency", () => {
  it("counts overlapping maintenance blocks once and releases only the named block, including safe retries", async () => {
    const arrival = futureNight(reception.actor, 50),
      departure = addDays(arrival, 3);
    const input = {
      blocked: true as const,
      roomId: ROOMS.std101,
      arrival,
      departure,
      idempotencyKey: newKey("block"),
      reason: "Mantenimiento sintético A",
    };
    const first = ok(await reception.service.setInventoryBlock(input));
    expect(ok(await reception.service.setInventoryBlock(input))).toEqual({
      ...first,
      replayed: true,
    });
    const second = ok(
      await reception.service.setInventoryBlock({
        ...input,
        arrival: addDays(arrival, 1),
        idempotencyKey: newKey("block-2"),
        reason: "Mantenimiento B",
      }),
    );
    const overlapping = ok(
      await reception.service.listInventoryBlocks({
        from: addDays(arrival, 1),
        to: addDays(departure, 1),
      }),
    );
    expect(overlapping).toHaveLength(2);
    expect(overlapping[0]).toMatchObject({
      id: first.blockId,
      roomId: ROOMS.std101,
      roomCode: "101",
      arrival,
      departure,
      reason: "Mantenimiento sintético A",
    });
    expect(
      ok(
        await reception.service.listInventoryBlocks({
          from: departure,
          to: addDays(departure, 1),
        }),
      ),
    ).toEqual([]);
    expect(
      ok(
        await reception.service.listInventoryBlocks({
          from: arrival,
          to: departure,
          roomId: ROOMS.std101,
        }),
      ),
    ).toHaveLength(2);
    expect(ok(await other.service.listInventoryBlocks({ from: arrival, to: departure }))).toEqual(
      [],
    );
    expect(await counters(TYPES.standard, addDays(arrival, 1))).toEqual({
      capacity: 3,
      committed: 0,
      blocked: 1,
    });
    const calendar = ok(await reception.service.getCalendar({ from: arrival, to: departure }));
    expect(calendar.roomTypes.find((t) => t.id === TYPES.standard)!.availability[arrival]).toBe(2);
    const release = {
      blocked: false as const,
      blockId: first.blockId,
      idempotencyKey: newKey("unblock"),
      reason: "Resuelto A",
    };
    ok(await reception.service.setInventoryBlock(release));
    expect(
      ok(await reception.service.listInventoryBlocks({ from: arrival, to: departure })),
    ).toHaveLength(1);
    expect(ok(await reception.service.setInventoryBlock(release)).replayed).toBe(true);
    expect(await counters(TYPES.standard, arrival)).toEqual({
      capacity: 3,
      committed: 0,
      blocked: 0,
    });
    expect(await counters(TYPES.standard, addDays(arrival, 1))).toEqual({
      capacity: 3,
      committed: 0,
      blocked: 1,
    });
    expect(
      await reception.service.setInventoryBlock({ ...input, reason: "Otros datos" }),
    ).toMatchObject({ status: "conflict", code: "idempotency_key_reused" });
    ok(
      await reception.service.setInventoryBlock({
        blocked: false,
        blockId: second.blockId,
        idempotencyKey: newKey("unblock-b"),
        reason: "Resuelto B",
      }),
    );
    expect(await counters(TYPES.standard, addDays(arrival, 1))).toMatchObject({ blocked: 0 });
    expect(await count(db, "inventory_blocks")).toBe(2);
    expect(
      (
        await db.query(
          "select count(*)::int n from public.audit_events where action like 'inventory.%'",
        )
      ).rows[0].n,
    ).toBe(4);
  });
  it("reduces type-only capacity, rejects physical and type conflicts, and preserves stays for human resolution", async () => {
    const arrival = futureNight(reception.actor, 60),
      departure = addDays(arrival, 3);
    ok(
      await reception.service.setInventoryBlock({
        blocked: true,
        roomId: ROOMS.std101,
        arrival,
        departure,
        idempotencyKey: newKey("block"),
        reason: "Fuera de servicio",
      }),
    );
    expect(
      await reception.service.createReservation({
        idempotencyKey: newKey("blocked-room"),
        guest: { fullName: "Sintético" },
        items: [stay(TYPES.standard, arrival, departure, { roomId: ROOMS.std101 })],
      }),
    ).toMatchObject({ status: "conflict", code: "room_unavailable" });
    const a = await booking(TYPES.standard, undefined, 60),
      b = await booking(TYPES.standard, std102, 60);
    expect(
      await reception.service.createReservation({
        idempotencyKey: newKey("capacity"),
        guest: { fullName: "Sin espacio" },
        items: [stay(TYPES.standard, arrival, departure)],
      }),
    ).toMatchObject({ status: "conflict", code: "inventory_unavailable" });
    const block = (roomId: string) =>
      reception.service.setInventoryBlock({
        blocked: true,
        roomId,
        arrival,
        departure,
        idempotencyKey: newKey("blocked-stay"),
        reason: "Conflicto requiere revisión",
      });
    expect(await block(std102)).toMatchObject({ status: "conflict", code: "room_unavailable" });
    expect(await block(std103)).toMatchObject({
      status: "conflict",
      code: "inventory_unavailable",
    });
    expect(ok(await reception.service.getReservation(a.r.id)).status).toBe("confirmed");
    expect(ok(await reception.service.getReservation(b.r.id)).status).toBe("confirmed");
    expect(await count(db, "inventory_blocks")).toBe(1);
    expect(await counters(TYPES.standard, arrival)).toEqual({
      capacity: 3,
      committed: 2,
      blocked: 1,
    });
    const assigned = await reception.service.assignReservation({
      ...meta(a.r),
      stayItemId: a.r.items[0]!.id,
      segments: [{ roomId: ROOMS.std101, arrival, departure }],
    });
    expect(assigned).toMatchObject({ status: "conflict", code: "room_unavailable" });
  });
  it("refreshes cached capacity when rooms become active/inactive and rejects unsellable configuration", async () => {
    const { r } = await booking();
    const arrival = r.items[0]!.arrival;
    try {
      await db.query("update public.rooms set active=false where id=$1", [std103]);
      expect(await counters(TYPES.standard, arrival)).toEqual({
        capacity: 2,
        committed: 1,
        blocked: 0,
      });
      expect(
        ok(
          await reception.service.getCalendar({ from: arrival, to: addDays(arrival, 1) }),
        ).roomTypes.find((t) => t.id === TYPES.standard)!.availability[arrival],
      ).toBe(1);
      await db.query("update public.rooms set active=false where id=$1", [std102]);
      await expect(
        db.query("update public.rooms set active=false where id=$1", [ROOMS.std101]),
      ).rejects.toMatchObject({ code: "PT409" });
      expect(await counters(TYPES.standard, arrival)).toEqual({
        capacity: 1,
        committed: 1,
        blocked: 0,
      });
      expect(
        (await db.query("select active from public.rooms where id=$1", [ROOMS.std101])).rows[0]
          .active,
      ).toBe(true);
    } finally {
      await db.query("update public.rooms set active=true where id=any($1::uuid[])", [
        [std102, std103],
      ]);
    }
    expect(await counters(TYPES.standard, arrival)).toEqual({
      capacity: 3,
      committed: 1,
      blocked: 0,
    });
  });
  it("serializes simultaneous blocking and booking of the last room", async () => {
    const arrival = futureNight(reception.actor, 70),
      departure = addDays(arrival, 1);
    const suiteRoom = (
      await db.query("select id from public.rooms where room_type_id=$1", [TYPES.suite])
    ).rows[0].id;
    const results = await Promise.all([
      reception.service.setInventoryBlock({
        blocked: true,
        roomId: suiteRoom,
        arrival,
        departure,
        idempotencyKey: newKey("race-block"),
        reason: "Trabajo",
      }),
      owner.service.createReservation({
        idempotencyKey: newKey("race-book"),
        guest: { fullName: "Reserva" },
        items: [stay(TYPES.suite, arrival, departure)],
      }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(["conflict", "ok"]);
    const c = await counters(TYPES.suite, arrival);
    expect(c.committed + c.blocked).toBe(1);
  });
});

describe("P02 pending holds and recovery using database time", () => {
  async function hold(offset = 100) {
    const arrival = futureNight(reception.actor, offset),
      departure = addDays(arrival, 2);
    const input = {
      idempotencyKey: newKey("hold"),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      guest: { fullName: "Retención Sintética" },
      items: [stay(TYPES.suite, arrival, departure)],
    };
    const created = ok(await reception.service.createHold(input));
    return { input, r: ok(await reception.service.getReservation(created.reservationId)) };
  }
  it("consumes pending inventory once and confirms once with revision-safe replay", async () => {
    const { r, input } = await hold();
    expect(r.status).toBe("pending");
    expect(await counters(TYPES.suite, r.items[0]!.arrival)).toMatchObject({ committed: 1 });
    const confirmation = meta(r, "confirm");
    ok(await reception.service.confirmHold(confirmation));
    expect(ok(await reception.service.getReservation(r.id)).status).toBe("confirmed");
    expect(ok(await reception.service.confirmHold(confirmation))).toMatchObject({
      revision: 2,
      replayed: true,
    });
    await expire(r.id);
    expect(ok(await reception.service.releaseExpiredHolds()).released).toBe(0);
    expect(ok(await reception.service.createHold(input))).toMatchObject({
      reservationId: r.id,
      replayed: true,
    });
    expect(await counters(TYPES.suite, r.items[0]!.arrival)).toMatchObject({ committed: 1 });
    expect(await reception.service.confirmHold({ ...meta(r), expectedRevision: 2 })).toMatchObject({
      status: "validation",
      code: "transition_invalid",
    });
  });
  it("rejects expired confirmation and recovers bounded batches exactly once after restart", async () => {
    const a = await hold(110),
      b = await hold(120);
    await expire(a.r.id);
    await expire(b.r.id);
    expect(await reception.service.confirmHold(meta(a.r))).toMatchObject({
      status: "validation",
      code: "hold_expired",
    });
    expect(ok(await reception.service.releaseExpiredHolds({ limit: 1 }))).toEqual({
      released: 1,
      hasMore: true,
    });
    const restarted = createReservationService(reception.client, reception.actor);
    expect(ok(await restarted.releaseExpiredHolds({ limit: 1 }))).toEqual({
      released: 1,
      hasMore: false,
    });
    expect(ok(await restarted.releaseExpiredHolds({ limit: 1 }))).toEqual({
      released: 0,
      hasMore: false,
    });
    expect(ok(await restarted.getReservation(a.r.id))).toMatchObject({
      status: "cancelled",
      revision: 2,
    });
    expect(await counters(TYPES.suite, a.r.items[0]!.arrival)).toMatchObject({ committed: 0 });
    expect(
      (
        await db.query(
          "select count(*)::int n from public.audit_events where action='reservation.hold_expired'",
        )
      ).rows[0].n,
    ).toBe(2);
    expect(await count(db, "folios")).toBe(2);
    expect(await count(db, "financial_entries")).toBe(0);
    expect(ok(await restarted.createHold(a.input)).replayed).toBe(true);
  });
  it("projects expired holds without getter writes and recovers on ordinary creation or explicit release", async () => {
    const a = await hold(130);
    await expire(a.r.id);
    const next = ok(
      await reception.service.createReservation({
        ...a.input,
        idempotencyKey: newKey("after-expiry"),
      }),
    );
    expect(next.reservationId).not.toBe(a.r.id);
    expect(ok(await reception.service.getReservation(a.r.id)).status).toBe("cancelled");
    const b = await hold(140);
    await expire(b.r.id);
    const observedTables = [
      "reservations",
      "audit_events",
      "room_assignments",
      "inventory_nights",
      "reservation_requests",
    ];
    const before = await Promise.all(
      observedTables.map(
        async (t) =>
          (await db.query(`select to_jsonb(t) v from public.${t} t order by to_jsonb(t)::text`))
            .rows,
      ),
    );
    const view = ok(
      await reception.service.getCalendar({
        from: b.r.items[0]!.arrival,
        to: b.r.items[0]!.departure,
      }),
    );
    expect(view.entries).toEqual([]);
    expect(
      view.roomTypes.find((t) => t.id === TYPES.suite)!.availability[b.r.items[0]!.arrival],
    ).toBe(1);
    expect(ok(await reception.service.getReservation(b.r.id))).toMatchObject({
      status: "pending",
      revision: 1,
    });
    expect(
      ok(await reception.service.searchReservations({ query: b.r.code })).reservations,
    ).toHaveLength(1);
    const after = await Promise.all(
      observedTables.map(
        async (t) =>
          (await db.query(`select to_jsonb(t) v from public.${t} t order by to_jsonb(t)::text`))
            .rows,
      ),
    );
    expect(after).toEqual(before);
    expect(await counters(TYPES.suite, b.r.items[0]!.arrival)).toMatchObject({ committed: 1 });
    expect(ok(await reception.service.releaseExpiredHolds())).toEqual({
      released: 1,
      hasMore: false,
    });
    expect(ok(await reception.service.releaseExpiredHolds())).toEqual({
      released: 0,
      hasMore: false,
    });
    expect(await counters(TYPES.suite, a.r.items[0]!.arrival)).toMatchObject({ committed: 1 });
  });
  it("allows pending change/cancel, rejects invalid expiry, and rolls back a multi-item failed hold completely", async () => {
    const { r, input } = await hold(150);
    const changed = ok(
      await reception.service.changeReservation({
        ...meta(r),
        items: [
          { ...input.items[0]!, id: r.items[0]!.id, departure: addDays(r.items[0]!.departure, 1) },
        ],
      }),
    );
    ok(
      await reception.service.cancelReservation({ ...meta(r), expectedRevision: changed.revision }),
    );
    expect(await counters(TYPES.suite, r.items[0]!.arrival)).toMatchObject({ committed: 0 });
    expect(
      await reception.service.createHold({
        ...input,
        idempotencyKey: newKey("bad-expiry"),
        expiresAt: new Date(Date.now() - 1000).toISOString(),
      }),
    ).toMatchObject({ status: "validation", code: "hold_expiry_invalid" });
    await booking(TYPES.suite, undefined, 160);
    const n = await count(db, "reservations"),
      g = await count(db, "guests"),
      f = await count(db, "folios"),
      audit = await count(db, "audit_events");
    const arrival = futureNight(reception.actor, 160);
    expect(
      await reception.service.createHold({
        ...input,
        idempotencyKey: newKey("bad-hold"),
        items: [
          stay(TYPES.standard, arrival, addDays(arrival, 2)),
          stay(TYPES.suite, arrival, addDays(arrival, 2)),
        ],
      }),
    ).toMatchObject({ status: "conflict", code: "inventory_unavailable" });
    expect(await count(db, "reservations")).toBe(n);
    expect(await count(db, "guests")).toBe(g);
    expect(await count(db, "folios")).toBe(f);
    expect(await count(db, "audit_events")).toBe(audit);
  });
});

describe("P02 literal bounded search and current authorization", () => {
  it("finds by code/name/contact/source reference with status/date filters and bounded hasMore", async () => {
    const a = await booking(TYPES.standard, undefined, 180),
      b = await booking(TYPES.family, undefined, 190),
      c = await booking(TYPES.standard, undefined, 200);
    await db.query(
      "update public.reservations set source_reference='synthetic-ref-42' where id=$1",
      [b.r.id],
    );
    for (const query of [a.r.code, "persona sintética", "PERSONA@EXAMPLE.TEST", "0000 1234"]) {
      const result = ok(await reception.service.searchReservations({ query }));
      expect(result.reservations.map((r) => r.id)).toContain(a.r.id);
    }
    expect(
      ok(
        await reception.service.searchReservations({ query: "synthetic-ref-42" }),
      ).reservations.map((r) => r.id),
    ).toEqual([b.r.id]);
    const limited = ok(await reception.service.searchReservations({ query: "", limit: 2 }));
    expect(limited.reservations).toHaveLength(2);
    expect(limited.hasMore).toBe(true);
    expect(ok(await reception.service.searchReservations({ query: "", limit: 3 })).hasMore).toBe(
      false,
    );
    const from = a.r.items[0]!.arrival,
      to = a.r.items[0]!.departure;
    expect(
      ok(await reception.service.searchReservations({ query: "", from, to })).reservations.map(
        (r) => r.id,
      ),
    ).toEqual([a.r.id]);
    expect(
      ok(await reception.service.searchReservations({ query: "", from: to, to: addDays(to, 1) }))
        .reservations,
    ).toEqual([]);
    ok(await reception.service.cancelReservation(meta(c.r)));
    expect(
      ok(
        await reception.service.searchReservations({ query: "", status: "cancelled" }),
      ).reservations.map((r) => r.id),
    ).toEqual([c.r.id]);
    for (const query of ["%", "_", ",id.neq.null", "') or true --"])
      expect(ok(await reception.service.searchReservations({ query })).reservations).toEqual([]);
    expect(await reception.service.searchReservations({ query: "", limit: 101 })).toMatchObject({
      status: "validation",
    });
    expect(await reception.service.searchReservations({ query: "", from })).toMatchObject({
      status: "validation",
    });
    expect(ok(await other.service.searchReservations({ query: "" })).reservations).toEqual([]);
  });
  it("denies forged property operations, hidden IDs and writes through user-scoped clients", async () => {
    const { r, input } = await booking();
    const item = r.items[0]!;
    const forged = createReservationService(other.client, {
      ...other.actor,
      property: reception.actor.property,
    });
    expect(await forged.cancelReservation(meta(r))).toMatchObject({ status: "denied" });
    expect(
      await forged.assignReservation({
        ...meta(r),
        stayItemId: item.id,
        segments: [{ roomId: ROOMS.std101, arrival: item.arrival, departure: item.departure }],
      }),
    ).toMatchObject({ status: "denied" });
    expect(
      await forged.changeReservation({ ...meta(r), items: [{ ...input.items[0]!, id: item.id }] }),
    ).toMatchObject({ status: "denied" });
    expect(await forged.searchReservations({ query: "" })).toMatchObject({ status: "denied" });
    expect(await forged.releaseExpiredHolds()).toMatchObject({ status: "denied" });
    expect(
      await forged.setInventoryBlock({
        blocked: true,
        roomId: ROOMS.std101,
        arrival: item.arrival,
        departure: item.departure,
        idempotencyKey: newKey("foreign-block"),
        reason: "Intento",
      }),
    ).toMatchObject({ status: "denied" });
    expect(await other.service.getReservation(r.id)).toMatchObject({ status: "not_found" });
    expect(await other.service.cancelReservation(meta(r))).toMatchObject({ status: "not_found" });
    expect((await other.client.from("inventory_blocks").select("id")).data).toEqual([]);
    const raw = await other.client.rpc("mutate_reservation", {
      p_property_id: VOLCAN,
      p_action: "cancel",
      p_reservation_id: r.id,
      p_expected_revision: 1,
      p_idempotency_key: newKey("raw-cross"),
      p_reason: "Intruso",
    });
    expect(raw.error?.code).toBe("PT403");
    expect(
      (
        await reception.client
          .from("stay_items")
          .update({ removed_at: new Date().toISOString() })
          .eq("id", item.id)
      ).error?.code,
    ).toBe("42501");
    expect(
      (
        await reception.client
          .from("room_assignments")
          .update({ released_at: new Date().toISOString() })
          .eq("stay_item_id", item.id)
      ).error?.code,
    ).toBe("42501");
    expect(
      (
        await reception.client.from("inventory_blocks").insert({
          property_id: VOLCAN,
          room_id: ROOMS.std101,
          arrival: item.arrival,
          departure: item.departure,
          reason: "Bypass",
          created_by: reception.actor.userId,
        })
      ).error?.code,
    ).toBe("42501");
    expect((await reception.client.from("reservation_requests").select("*")).error?.code).toBe(
      "42501",
    );
    expect(
      (await anonClient().rpc("release_expired_holds", { p_property_id: VOLCAN })).error?.code,
    ).toBe("42501");
    expect(ok(await reception.service.getReservation(r.id))).toEqual(r);
  });
  it("rechecks revoked permissions before replay and supports view-only getters without allowing mutation", async () => {
    const { r, input } = await booking();
    const change = { ...meta(r), items: [{ ...input.items[0]!, id: r.items[0]!.id }] };
    ok(await reception.service.changeReservation(change));
    await db.query(
      "delete from public.role_permissions where role='reception' and permission='reservations.manage'",
    );
    try {
      expect(await reception.service.changeReservation(change)).toMatchObject({ status: "denied" });
      expect(
        await reception.service.cancelReservation({ ...meta(r), expectedRevision: 2 }),
      ).toMatchObject({ status: "denied" });
      expect(
        ok(await reception.service.searchReservations({ query: r.code })).reservations,
      ).toHaveLength(1);
      expect(
        (
          await reception.service.getCalendar({
            from: r.items[0]!.arrival,
            to: r.items[0]!.departure,
          })
        ).status,
      ).toBe("ok");
    } finally {
      await db.query(
        "insert into public.role_permissions(role,permission) values('reception','reservations.manage')",
      );
    }
    await db.query(
      "delete from public.role_permissions where role='reception' and permission='reservations.view'",
    );
    try {
      expect(await reception.service.searchReservations({ query: r.code })).toMatchObject({
        status: "denied",
      });
      expect(await reception.service.getReservation(r.id)).toMatchObject({ status: "not_found" });
      expect(
        await reception.service.getCalendar({
          from: r.items[0]!.arrival,
          to: r.items[0]!.departure,
        }),
      ).toMatchObject({ status: "denied" });
    } finally {
      await db.query(
        "insert into public.role_permissions(role,permission) values('reception','reservations.view')",
      );
    }
  });
  it("rejects malformed raw RPC mutations and invalid lifecycle transitions without partial effects", async () => {
    const { r } = await booking();
    const item = r.items[0]!;
    const raw = (action: string, payload: Json, extra: Record<string, unknown> = {}) =>
      reception.client.rpc("mutate_reservation", {
        p_property_id: VOLCAN,
        p_action: action,
        p_reservation_id: r.id,
        p_expected_revision: 1,
        p_idempotency_key: newKey("raw-bad"),
        p_reason: "Validación",
        p_payload: payload,
        ...extra,
      });
    for (const payload of [
      {
        stay_item_id: item.id,
        segments: [
          { room_id: ROOMS.std101, arrival: item.arrival, departure: addDays(item.departure, -1) },
        ],
      },
      {
        stay_item_id: item.id,
        segments: [{ room_id: ROOMS.std101, arrival: "tomorrow", departure: item.departure }],
      },
      { stay_item_id: item.id, segments: [] },
    ])
      expect((await raw("assign", payload)).error?.code).toBe("PT422");
    expect((await raw("cancel", {}, { p_expected_revision: null })).error?.code).toBe("PT422");
    expect((await raw("cancel", {}, { p_reason: "" })).error?.code).toBe("PT422");
    expect((await raw("check_in", {})).error?.code).toBe("PT422");
    expect(
      (
        await raw("change", {
          items: [
            {
              id: item.id,
              room_type_id: TYPES.standard,
              arrival: item.arrival,
              departure: item.departure,
              adults: 1,
            },
            {
              id: item.id,
              room_type_id: TYPES.standard,
              arrival: item.arrival,
              departure: item.departure,
              adults: 1,
            },
          ],
        })
      ).error?.code,
    ).toBe("PT422");
    expect(ok(await reception.service.getReservation(r.id))).toEqual(r);
    expect(await count(db, "audit_events")).toBe(1);
    expect(await count(db, "reservation_requests")).toBe(1);
    ok(await reception.service.cancelReservation(meta(r)));
    expect(
      await reception.service.assignReservation({
        ...meta(r),
        expectedRevision: 2,
        stayItemId: item.id,
        segments: [{ roomId: null, arrival: item.arrival, departure: item.departure }],
      }),
    ).toMatchObject({ status: "validation", code: "transition_invalid" });
  });
});

describe("P02 database calendar and race boundaries", () => {
  it("validates arrival against property-local today and retains UTC audit instants", async () => {
    const dates = (
      await db.query(`select to_char(clock_timestamp() at time zone 'Etc/GMT+12','YYYY-MM-DD') behind,
      to_char(clock_timestamp() at time zone 'Pacific/Kiritimati','YYYY-MM-DD') ahead`)
    ).rows[0];
    expect(dates.ahead > dates.behind).toBe(true);
    const input = {
      idempotencyKey: newKey("local-date"),
      guest: { fullName: "Calendario Sintético" },
      items: [
        stay(TYPES.standard, dates.behind as LocalDate, addDays(dates.behind as LocalDate, 1)),
      ],
    };
    try {
      await db.query("update public.properties set timezone='Etc/GMT+12' where id=$1", [VOLCAN]);
      const created = ok(await reception.service.createReservation(input));
      expect(
        ok(await reception.service.getReservation(created.reservationId)).items[0]!.arrival,
      ).toBe(dates.behind);
      await db.query("update public.properties set timezone='Pacific/Kiritimati' where id=$1", [
        VOLCAN,
      ]);
      expect(
        await reception.service.createReservation({
          ...input,
          idempotencyKey: newKey("past-local"),
        }),
      ).toMatchObject({ status: "validation", code: "arrival_in_past" });
      const audit = (
        await db.query("select occurred_at from public.audit_events where record_id=$1", [
          created.reservationId,
        ])
      ).rows[0].occurred_at;
      expect(Math.abs(Date.now() - audit.getTime())).toBeLessThan(10_000);
    } finally {
      await db.query("update public.properties set timezone=$1 where id=$2", [
        reception.actor.property.timezone,
        VOLCAN,
      ]);
    }
  });
  it("serializes expired confirmation versus two recovery callers without double release", async () => {
    const arrival = futureNight(reception.actor, 210),
      departure = addDays(arrival, 1);
    const created = ok(
      await reception.service.createHold({
        idempotencyKey: newKey("race-expiry"),
        expiresAt: new Date(Date.now() + 60000).toISOString(),
        guest: { fullName: "Carrera Sintética" },
        items: [stay(TYPES.standard, arrival, departure, { roomId: ROOMS.std101 })],
      }),
    );
    const r = ok(await reception.service.getReservation(created.reservationId));
    await expire(r.id);
    const [confirmation, a, b] = await Promise.all([
      reception.service.confirmHold(meta(r)),
      owner.service.releaseExpiredHolds({ limit: 1 }),
      reception.service.releaseExpiredHolds({ limit: 1 }),
    ]);
    expect(["validation", "conflict"]).toContain(confirmation.status);
    expect(ok(a).released + ok(b).released).toBe(1);
    expect(await counters(TYPES.standard, arrival)).toEqual({
      capacity: 3,
      committed: 0,
      blocked: 0,
    });
    expect(
      (
        await db.query(
          "select count(*)::int n from public.audit_events where action='reservation.hold_expired'",
        )
      ).rows[0].n,
    ).toBe(1);
    expect(
      (
        await db.query(
          "select count(*)::int n from public.room_assignments where released_at is null",
        )
      ).rows[0].n,
    ).toBe(0);
  });
  it("handles malformed raw full-item payloads as validation and denies private helper access", async () => {
    const { r } = await booking();
    for (const items of [null, {}, "invalid", [], [null]]) {
      const result = await reception.client.rpc("mutate_reservation", {
        p_property_id: VOLCAN,
        p_action: "change",
        p_reservation_id: r.id,
        p_expected_revision: 1,
        p_idempotency_key: newKey("malformed"),
        p_reason: "Validar",
        p_payload: { items },
      });
      expect(result.error?.code).toBe("PT422");
    }
    // Use a real authenticated SQL role for private, non-API-exposed helpers.
    const connection = await db.connect();
    try {
      await connection.query("begin");
      await connection.query("set local role authenticated");
      await expect(
        connection.query("select private.reconcile_inventory($1)", [VOLCAN]),
      ).rejects.toMatchObject({ code: "42501" });
    } finally {
      await connection.query("rollback");
      connection.release();
    }
    expect(ok(await reception.service.getReservation(r.id))).toEqual(r);
  });
});

describe("P02 coordinator review regression cases", () => {
  it("reclaims another expired hold before assignment and full-item changes, preserving each mutation receipt/reason", async () => {
    for (const action of ["assign", "change"] as const) {
      const offset = action === "assign" ? 230 : 240;
      const arrival = futureNight(reception.actor, offset),
        departure = addDays(arrival, 3);
      const h = ok(
        await reception.service.createHold({
          idempotencyKey: newKey("other-hold"),
          expiresAt: new Date(Date.now() + 60000).toISOString(),
          guest: { fullName: "Retención ajena" },
          items: [stay(TYPES.standard, arrival, departure, { roomId: ROOMS.std101 })],
        }),
      );
      const { r, input } = await booking(TYPES.standard, undefined, offset);
      await expire(h.reservationId);
      const view = ok(await reception.service.getCalendar({ from: arrival, to: departure }));
      expect(view.entries).toHaveLength(1);
      expect(view.roomTypes.find((t) => t.id === TYPES.standard)!.availability[arrival]).toBe(2);
      const change = { ...meta(r), reason: `Reasignación humana ${action}` };
      const operation = () =>
        action === "assign"
          ? reception.service.assignReservation({
              ...change,
              stayItemId: r.items[0]!.id,
              segments: [{ roomId: ROOMS.std101, arrival, departure }],
            })
          : reception.service.changeReservation({
              ...change,
              items: [{ ...input.items[0]!, id: r.items[0]!.id, roomId: ROOMS.std101 }],
            });
      expect(ok(await operation())).toMatchObject({ revision: 2, replayed: false });
      expect(ok(await operation())).toMatchObject({ revision: 2, replayed: true });
      expect(ok(await reception.service.getReservation(h.reservationId))).toMatchObject({
        status: "cancelled",
        revision: 2,
      });
      expect(ok(await reception.service.getReservation(r.id)).items[0]!.assignedRoom?.id).toBe(
        ROOMS.std101,
      );
      expect(await counters(TYPES.standard, arrival)).toEqual({
        capacity: 3,
        committed: 1,
        blocked: 0,
      });
      expect(
        (
          await db.query(
            "select details->>'reason' reason from public.audit_events where record_id=$1 and action=$2",
            [r.id, `reservation.${action}`],
          )
        ).rows,
      ).toEqual([{ reason: change.reason }]);
    }
  });
  it("retires a room after a completed past stay while preserving recorded historical nights and future capacity", async () => {
    const { r } = await booking(TYPES.standard, ROOMS.std101, 250);
    const past = (
      await db.query(
        "select to_char((now() at time zone 'America/Costa_Rica')::date-10,'YYYY-MM-DD') as local_date",
      )
    ).rows[0].local_date as LocalDate;
    const departure = addDays(past, 3);
    // P04 owns check-out; stage only this completed historical fixture with SQL.
    await db.query("update public.reservations set status='checked_out' where id=$1", [r.id]);
    await db.query("update public.stay_items set arrival=$1,departure=$2 where reservation_id=$3", [
      past,
      departure,
      r.id,
    ]);
    await db.query(
      "update public.room_assignments set nights=daterange($1,$2,'[)') where stay_item_id=$3",
      [past, departure, r.items[0]!.id],
    );
    await db.query("delete from public.inventory_nights");
    await db.query(
      `insert into public.inventory_nights(property_id,room_type_id,night,capacity,committed)
      select $1,$2,d,3,1 from generate_series($3::date,$4::date-1,interval '1 day') d`,
      [VOLCAN, TYPES.standard, past, departure],
    );
    const future = await booking(TYPES.standard, undefined, 260);
    const pastBefore = await counters(TYPES.standard, past);
    try {
      await db.query("update public.rooms set active=false where id=$1", [ROOMS.std101]);
      expect(await counters(TYPES.standard, past)).toEqual(pastBefore);
      expect(await counters(TYPES.standard, future.r.items[0]!.arrival)).toEqual({
        capacity: 2,
        committed: 1,
        blocked: 0,
      });
      const historical = ok(await reception.service.getCalendar({ from: past, to: departure }));
      expect(historical.entries).toHaveLength(1);
      expect(historical.entries[0]?.roomId).toBe(ROOMS.std101);
      expect(
        historical.roomTypes.find((t) => t.id === TYPES.standard)!.rooms.map((r) => r.id),
      ).toContain(ROOMS.std101);
      expect(historical.roomTypes.find((t) => t.id === TYPES.standard)!.availability[past]).toBe(2);
      expect(ok(await reception.service.getReservation(r.id)).items[0]!.assignedRoom?.id).toBe(
        ROOMS.std101,
      );
      const current = ok(
        await reception.service.getCalendar({
          from: future.r.items[0]!.arrival,
          to: future.r.items[0]!.departure,
        }),
      );
      expect(
        current.roomTypes.find((t) => t.id === TYPES.standard)!.availability[
          future.r.items[0]!.arrival
        ],
      ).toBe(1);
    } finally {
      await db.query("update public.rooms set active=true where id=$1", [ROOMS.std101]);
    }
    expect(await counters(TYPES.standard, past)).toEqual(pastBefore);
  });
});
