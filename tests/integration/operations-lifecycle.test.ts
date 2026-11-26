// P06 real-database checks through the public operations/reservation services.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { addDays, localToday } from "@/contracts/dates";
import type { FinanceReadService } from "@/contracts/finance";
import type { OperationResult } from "@/contracts/result";
import { createOperationsService } from "@/modules/operations";
import { createStayService, type StayResult } from "@/modules/reservations";
import { adminDb, clearReservations, newKey, ROOMS, signedIn, stay, TYPES, USERS } from "./helpers";
import { ensureOperationsSchema } from "./operations-schema";

const db = adminDb();
type Session = Awaited<ReturnType<typeof signedIn>>;
let reception: Session;
let owner: Session;
let other: Session;
const ops = (s: Session) => createOperationsService(s.client, s.actor, s.service);
const STD102 = "30000000-0000-4000-8000-000000000002";
const SUITE = "30000000-0000-4000-8000-000000000006";

function ok<T>(result: OperationResult<T> | StayResult<T>): T {
  expect(result.status, JSON.stringify(result)).toBe("ok");
  if (result.status !== "ok") throw new Error(JSON.stringify(result));
  return result.data;
}
const today = () => localToday(reception.actor.property.timezone);

beforeAll(async () => {
  await ensureOperationsSchema(db);
  reception = await signedIn(USERS.reception);
  owner = await signedIn(USERS.owner);
  other = await signedIn(USERS.otherReception);
});
beforeEach(async () => {
  await clearReservations(db);
  await db.query(
    "truncate public.operations_task_events, public.operations_tasks, public.operations_requests cascade",
  );
});
afterAll(async () => {
  // Leave no readiness decisions behind: other suites expect rooms without records (unknown).
  await db.query(
    "truncate public.operations_task_events, public.operations_tasks, public.operations_requests cascade",
  );
  await db.query("truncate public.room_readiness_records");
  await db.end();
});

describe("cleaning and maintenance tasks", () => {
  it("create → assign → start → complete keeps actor/time/status history and is idempotent", async () => {
    const o = ops(reception);
    const staff = ok(await o.listStaff());
    expect(staff.map((s) => s.displayName).length).toBeGreaterThanOrEqual(2);
    const ownerMember = staff.find((s) => s.role === "owner")!;
    const create = {
      idempotencyKey: newKey("task"),
      kind: "cleaning" as const,
      roomId: ROOMS.std101,
      title: "Limpieza de salida 101",
      dueDate: today(),
    };
    const created = ok(await o.createTask(create));
    expect(created).toMatchObject({ status: "open", revision: 1, replayed: false });
    expect(ok(await o.createTask(create))).toMatchObject({
      taskId: created.taskId,
      replayed: true,
    });
    expect(await o.createTask({ ...create, title: "Otro título" })).toMatchObject({
      status: "conflict",
      code: "idempotency_key_reused",
    });

    const step = (action: "assign" | "start" | "complete", revision: number, extra = {}) =>
      o.updateTask({
        action,
        taskId: created.taskId,
        expectedRevision: revision,
        idempotencyKey: newKey(action),
        ...extra,
      });
    expect(
      ok(await step("assign", 1, { assigneeMembershipId: ownerMember.membershipId })),
    ).toMatchObject({ revision: 2 });
    expect(await step("start", 1)).toMatchObject({ status: "conflict", code: "stale_revision" });
    expect(ok(await step("start", 2))).toMatchObject({ status: "in_progress", revision: 3 });
    expect(ok(await step("complete", 3))).toMatchObject({ status: "done", revision: 4 });
    expect(await step("start", 4)).toMatchObject({
      status: "validation",
      code: "transition_invalid",
    });

    const task = ok(await o.getTask(created.taskId));
    expect(task).toMatchObject({ status: "done", assigneeMembershipId: ownerMember.membershipId });
    expect(task.events.map((e) => [e.action, e.fromStatus, e.toStatus])).toEqual([
      ["created", null, "open"],
      ["assigned", "open", "open"],
      ["started", "open", "in_progress"],
      ["completed", "in_progress", "done"],
    ]);
    expect(new Set(task.events.map((e) => e.actorId))).toEqual(new Set([reception.actor.userId]));
    const instants = task.events.map((e) => Date.parse(e.occurredAt));
    expect(instants.every((t, i) => i === 0 || t >= instants[i - 1]!)).toBe(true);
  });

  it("requires a room for cleaning and reasons for cancel/reopen; maintenance does not block inventory", async () => {
    const o = ops(reception);
    expect(
      await o.createTask({
        idempotencyKey: newKey("x"),
        kind: "cleaning",
        title: "Sin habitación",
      }),
    ).toMatchObject({ status: "validation" });
    const night = addDays(today(), 3);
    const before = ok(await reception.service.getCalendar({ from: night, to: addDays(night, 1) }));
    const m = ok(
      await o.createTask({
        idempotencyKey: newKey("m"),
        kind: "maintenance",
        roomId: SUITE,
        title: "Revisar aire acondicionado",
      }),
    );
    const after = ok(await reception.service.getCalendar({ from: night, to: addDays(night, 1) }));
    expect(after.roomTypes.map((t) => t.availability)).toEqual(
      before.roomTypes.map((t) => t.availability),
    );
    expect(
      await o.updateTask({
        action: "cancel",
        taskId: m.taskId,
        expectedRevision: 1,
        idempotencyKey: newKey("c"),
      }),
    ).toMatchObject({ status: "validation", field: "reason" });
    const cancelled = ok(
      await o.updateTask({
        action: "cancel",
        taskId: m.taskId,
        expectedRevision: 1,
        idempotencyKey: newKey("c"),
        reason: "Duplicada",
      }),
    );
    expect(cancelled.status).toBe("cancelled");
    const reopened = ok(
      await o.updateTask({
        action: "reopen",
        taskId: m.taskId,
        expectedRevision: 2,
        idempotencyKey: newKey("r"),
        reason: "Volvió a fallar",
      }),
    );
    expect(reopened).toMatchObject({ status: "open", revision: 3 });
    expect(ok(await o.getTask(m.taskId)).events.at(-1)).toMatchObject({
      action: "reopened",
      reason: "Volvió a fallar",
    });
  });

  it("isolates properties and rejects foreign assignees and anonymous callers", async () => {
    const volcan = ops(reception);
    const t = ok(
      await volcan.createTask({
        idempotencyKey: newKey("t"),
        kind: "cleaning",
        roomId: ROOMS.std101,
        title: "Limpieza",
      }),
    );
    const lago = ops(other);
    expect(await lago.getTask(t.taskId)).toMatchObject({ status: "not_found" });
    expect(ok(await lago.listTasks())).toEqual([]);
    expect(
      await lago.updateTask({
        action: "start",
        taskId: t.taskId,
        expectedRevision: 1,
        idempotencyKey: newKey("x"),
      }),
    ).toMatchObject({ status: "not_found" });
    const lagoStaff = ok(await lago.listStaff());
    expect(
      await volcan.updateTask({
        action: "assign",
        taskId: t.taskId,
        expectedRevision: 1,
        idempotencyKey: newKey("a"),
        assigneeMembershipId: lagoStaff[0]!.membershipId,
      }),
    ).toMatchObject({ status: "validation", code: "assignee_invalid" });
    const { error } = await (await import("./helpers")).anonClient().rpc(
      "operations_mutate" as never,
      {
        p_property_id: reception.actor.property.id,
        p_action: "create",
        p_idempotency_key: newKey("anon"),
        p_payload: { kind: "maintenance", title: "x" },
      } as never,
    );
    expect(error).not.toBeNull();
    const { rows } = await db.query("select count(*)::int as n from public.operations_tasks");
    expect(rows[0].n).toBe(1);
  });
});

describe("out-of-service periods (reservation public interface)", () => {
  it("blocks and releases a free room, adjusting availability, idempotently", async () => {
    const o = ops(reception);
    const from = addDays(today(), 10);
    const to = addDays(from, 2);
    const availability = async () =>
      ok(await reception.service.getCalendar({ from, to })).roomTypes.find(
        (t) => t.id === TYPES.standard,
      )!.availability;
    const before = await availability();
    const input = {
      idempotencyKey: newKey("block"),
      roomId: STD102,
      roomTypeId: TYPES.standard,
      arrival: from,
      departure: to,
      reason: "Pintura (ficticio)",
    };
    const blocked = ok(await o.blockRoom(input));
    expect(ok(await o.blockRoom(input))).toMatchObject({
      blockId: blocked.blockId,
      replayed: true,
    });
    const after = await availability();
    expect(Object.values(after)).toEqual(Object.values(before).map((n) => n - 1));
    const list = ok(await o.listBlocks({ from, to }));
    expect(list).toEqual([
      expect.objectContaining({
        id: blocked.blockId,
        roomCode: "102",
        arrival: from,
        departure: to,
      }),
    ]);
    expect(ok(await ops(other).listBlocks({ from, to }))).toEqual([]);

    const release = {
      idempotencyKey: newKey("release"),
      blockId: blocked.blockId,
      reason: "Terminado",
    };
    ok(await o.releaseBlock(release));
    expect(ok(await o.releaseBlock(release))).toMatchObject({ replayed: true });
    expect(await o.releaseBlock({ ...release, idempotencyKey: newKey("again") })).toMatchObject({
      status: "validation",
      code: "block_released",
    });
    expect(ok(await o.listBlocks({ from, to }))).toEqual([]);
    expect(await availability()).toEqual(before);
  });

  it("refuses a block over an assigned stay and lists it without changing the reservation", async () => {
    const arrival = addDays(today(), 20);
    const created = ok(
      await reception.service.createReservation({
        idempotencyKey: newKey("res"),
        guest: { fullName: "Huésped Ficticio Bloqueo" },
        items: [stay(TYPES.standard, arrival, addDays(arrival, 3), { roomId: STD102 })],
      }),
    );
    const before = ok(await reception.service.getReservation(created.reservationId));
    const result = await ops(reception).blockRoom({
      idempotencyKey: newKey("block"),
      roomId: STD102,
      roomTypeId: TYPES.standard,
      arrival: addDays(arrival, 1),
      departure: addDays(arrival, 2),
      reason: "Fuga (ficticio)",
    });
    expect(result).toMatchObject({ status: "conflict", code: "room_unavailable" });
    const conflicts = (result as { details: { conflicts: { code: string }[] } }).details.conflicts;
    expect(conflicts.map((c) => c.code)).toEqual([created.code]);
    const after = ok(await reception.service.getReservation(created.reservationId));
    expect(after).toEqual(before);
    expect(ok(await ops(reception).listBlocks({ from: arrival, to: addDays(arrival, 3) }))).toEqual(
      [],
    );
  });

  it("refuses a block that would leave an unassigned booking without a room of its type", async () => {
    const arrival = addDays(today(), 30);
    const created = ok(
      await reception.service.createReservation({
        idempotencyKey: newKey("suite"),
        guest: { fullName: "Huésped Ficticio Suite" },
        items: [stay(TYPES.suite, arrival, addDays(arrival, 2))],
      }),
    );
    const result = await ops(reception).blockRoom({
      idempotencyKey: newKey("block"),
      roomId: SUITE,
      roomTypeId: TYPES.suite,
      arrival,
      departure: addDays(arrival, 1),
      reason: "Mantenimiento (ficticio)",
    });
    expect(result).toMatchObject({ status: "conflict", code: "inventory_unavailable" });
    const conflicts = (
      result as { details: { conflicts: { code: string; roomId: string | null }[] } }
    ).details.conflicts;
    expect(conflicts).toEqual([expect.objectContaining({ code: created.code, roomId: null })]);
    expect(ok(await reception.service.getReservation(created.reservationId)).status).toBe(
      "confirmed",
    );
  });
});

/** TEST ADAPTER over P07's public summary RPC (as in P04) so checkout can create a turnover need. */
function financeReader(session: Session): FinanceReadService {
  return {
    async getReservationFinancialSummary(reservationId) {
      const { data, error } = await session.client.rpc("finance_reservation_summary", {
        p_property_id: session.actor.property.id,
        p_reservation_id: reservationId,
      });
      if (error)
        return { status: "not_found", code: "finance_unavailable", message: error.message };
      const s = data as {
        folios: { folio_id: string; currency: string; balance_minor: string; revision: number }[];
        unreconciled: boolean;
      };
      return {
        status: "ok",
        data: {
          reservationId,
          unreconciled: s.unreconciled,
          folios: s.folios.map((f) => ({
            folioId: f.folio_id,
            currency: f.currency,
            balanceMinor: f.balance_minor,
            revision: f.revision,
          })),
        },
      };
    },
  };
}

describe("room readiness seam", () => {
  /** Real P04 flow: book tonight in 101, check in, (FIXTURE clock) shift back, check out. */
  async function checkedOutOf101() {
    const created = ok(
      await reception.service.createReservation({
        idempotencyKey: newKey("res"),
        guest: { fullName: "Huésped Ficticio Salida" },
        items: [stay(TYPES.standard, today(), addDays(today(), 1), { roomId: ROOMS.std101 })],
      }),
    );
    const stays = createStayService(owner.client, owner.actor, financeReader(owner));
    const r = ok(await reception.service.getReservation(created.reservationId));
    ok(
      await stays.checkIn({
        reservationId: r.id,
        expectedRevision: r.revision,
        idempotencyKey: newKey("ci"),
        reason: "Revisada",
        acceptedRooms: [ROOMS.std101],
      }),
    );
    await db.query(
      `update public.room_assignments a set nights = daterange(lower(a.nights) - 1, upper(a.nights) - 1, '[)')
       from public.stay_items s where s.id = a.stay_item_id and s.reservation_id = $1`,
      [r.id],
    );
    await db.query(
      "update public.stay_items set arrival = arrival - 1, departure = departure - 1 where reservation_id = $1",
      [r.id],
    );
    const status = ok(await stays.getStayStatus(r.id));
    ok(
      await stays.checkOut({
        reservationId: r.id,
        expectedRevision: r.revision + 1,
        idempotencyKey: newKey("co"),
        folioRevisions: (status.folios ?? []).map((f) => ({
          folioId: f.folioId,
          revision: f.revision,
        })),
      }),
    );
  }
  const board = async (night = today()) =>
    ok(await ops(reception).readRoomBoard(night)).find((r) => r.roomId === ROOMS.std101)!;

  it("completing cleaning does not make a room ready; an explicit clean decision does", async () => {
    expect((await board()).readiness).toBe("unknown");
    await checkedOutOf101();
    expect(await board()).toMatchObject({ readiness: "dirty", openTurnoverNeeds: 1 });

    const o = ops(reception);
    const task = ok(
      await o.createTask({
        idempotencyKey: newKey("t"),
        kind: "cleaning",
        roomId: ROOMS.std101,
        title: "Limpieza de salida",
      }),
    );
    expect(
      await o.recordRoomReadiness({
        idempotencyKey: newKey("early"),
        roomId: ROOMS.std101,
        state: "clean",
        reason: "x",
        taskId: task.taskId,
      }),
    ).toMatchObject({ status: "validation", code: "task_invalid" });
    ok(
      await o.updateTask({
        action: "complete",
        taskId: task.taskId,
        expectedRevision: 1,
        idempotencyKey: newKey("done"),
      }),
    );
    expect((await board()).readiness).toBe("dirty");

    const dirty = ok(
      await o.recordRoomReadiness({
        idempotencyKey: newKey("dirty"),
        roomId: ROOMS.std101,
        state: "dirty",
        reason: "Falta ropa de cama",
      }),
    );
    expect(dirty.turnoverNeedsResolved).toBe(0);
    const input = {
      idempotencyKey: newKey("clean"),
      roomId: ROOMS.std101,
      state: "clean" as const,
      reason: "Inspeccionada por recepción",
      taskId: task.taskId,
    };
    expect(ok(await o.recordRoomReadiness(input))).toMatchObject({
      turnoverNeedsResolved: 1,
      replayed: false,
    });
    expect(ok(await o.recordRoomReadiness(input))).toMatchObject({ replayed: true });
    expect(await board()).toMatchObject({ readiness: "clean", openTurnoverNeeds: 0 });
    // As-of: a decision effective today never rewrites earlier nights.
    expect((await board(addDays(today(), -1))).readiness).toBe("unknown");
    expect(
      await ops(other).recordRoomReadiness({ ...input, idempotencyKey: newKey("lago") }),
    ).toMatchObject({ status: "validation" });
  });

  it("resolves only due turnover needs, dates decisions locally and rolls back failed calls", async () => {
    await checkedOutOf101();
    const o = ops(reception);
    // FIXTURE: a second need due tomorrow (as a later checkout would create), written directly.
    const { rows: due } = await db.query(
      "select property_id, reservation_id, stay_item_id from public.room_turnover_needs limit 1",
    );
    const other101 = await db.query(
      `insert into public.stay_items(property_id, reservation_id, room_type_id, arrival, departure, adults)
       select property_id, reservation_id, room_type_id, arrival, departure, adults from public.stay_items where id = $1
       returning id`,
      [due[0].stay_item_id],
    );
    await db.query(
      `insert into public.room_turnover_needs(property_id, room_id, reservation_id, stay_item_id, needed_from)
       values ($1, $2, $3, $4, $5)`,
      [
        due[0].property_id,
        ROOMS.std101,
        due[0].reservation_id,
        other101.rows[0].id,
        addDays(today(), 1),
      ],
    );
    const counts = async () =>
      (
        await db.query(
          `select (select count(*)::int from public.room_readiness_records) as records,
                  (select count(*)::int from public.room_turnover_needs where resolved_at is null) as open`,
        )
      ).rows[0];

    // Rollback: an invalid linked task fails without a record or a resolved need.
    const bogus = ok(
      await o.createTask({
        idempotencyKey: newKey("m"),
        kind: "maintenance",
        roomId: ROOMS.std101,
        title: "Grifo",
      }),
    );
    const before = await counts();
    expect(
      await o.recordRoomReadiness({
        idempotencyKey: newKey("bad"),
        roomId: ROOMS.std101,
        state: "clean",
        reason: "x",
        taskId: bogus.taskId,
      }),
    ).toMatchObject({ status: "validation", code: "task_invalid" });
    expect(await counts()).toEqual(before);
    expect(before.open).toBe(2);

    // Anonymous and foreign-property callers are denied without effects.
    const { error } = await (await import("./helpers")).anonClient().rpc(
      "record_room_readiness" as never,
      {
        p_property_id: reception.actor.property.id,
        p_room_id: ROOMS.std101,
        p_state: "clean",
        p_idempotency_key: newKey("anon"),
        p_reason: "x",
      } as never,
    );
    expect(error).not.toBeNull();
    expect(await ops(other).readRoomBoard(today())).toMatchObject({ status: "ok" });
    expect(ok(await ops(other).readRoomBoard(today())).some((r) => r.roomId === ROOMS.std101)).toBe(
      false,
    );
    expect(await counts()).toEqual(before);

    // Clean today resolves only the need already due; tomorrow's need keeps tomorrow dirty.
    const clean = ok(
      await o.recordRoomReadiness({
        idempotencyKey: newKey("clean"),
        roomId: ROOMS.std101,
        state: "clean",
        reason: "Inspección",
      }),
    );
    expect(clean.turnoverNeedsResolved).toBe(1);
    expect(await counts()).toEqual({ records: before.records + 1, open: 1 });
    expect((await board()).readiness).toBe("clean");
    expect(await board(addDays(today(), 1))).toMatchObject({
      readiness: "dirty",
      openTurnoverNeeds: 1,
    });

    // Effective-date history: stored as the property-local date; earlier nights unchanged.
    const { rows } = await db.query(
      "select to_char(effective_from, 'YYYY-MM-DD') as d, state from public.room_readiness_records order by id",
    );
    expect(rows).toEqual([{ d: today(), state: "clean" }]);
    expect((await board(addDays(today(), -1))).readiness).toBe("unknown");
    expect((await board(addDays(today(), -1))).lastRecord).toBeNull();
  });

  it("a clean decision does not release an out-of-service block", async () => {
    const o = ops(reception);
    const blocked = ok(
      await o.blockRoom({
        idempotencyKey: newKey("b"),
        roomId: ROOMS.std101,
        roomTypeId: TYPES.standard,
        arrival: today(),
        departure: addDays(today(), 1),
        reason: "Reparación",
      }),
    );
    ok(
      await o.recordRoomReadiness({
        idempotencyKey: newKey("c"),
        roomId: ROOMS.std101,
        state: "clean",
        reason: "Limpia",
      }),
    );
    expect((await board()).readiness).toBe("out_of_service");
    expect(
      ok(await o.listBlocks({ from: today(), to: addDays(today(), 1) })).map((b) => b.id),
    ).toEqual([blocked.blockId]);
  });
});
