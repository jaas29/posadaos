import { describe, expect, it } from "vitest";
import {
  submitAssign,
  submitCancel,
  submitChange,
  submitCreate,
} from "@/app/(staff)/reservas/_lib/operations";
import { FIXTURE_RESERVATION, fixtureService, form } from "./fixtures/reservation-service.fixture";

const KEY = "11111111-2222-4333-8444-555555555555";
const fresh = () => "fresh-key-0001";
const item = FIXTURE_RESERVATION.items[0]!;

const mutation = {
  reservationId: FIXTURE_RESERVATION.id,
  expectedRevision: "3",
  idempotencyKey: KEY,
  reason: "Cambio pedido por el huésped",
};

const itemFields = (index: number, values: Record<string, string>) =>
  Object.fromEntries(Object.entries(values).map(([k, v]) => [`item.${index}.${k}`, v]));

const existingItem = itemFields(0, {
  id: item.id,
  roomTypeId: item.roomTypeId,
  roomId: "",
  arrival: "2026-12-01",
  departure: "2026-12-06",
  adults: "2",
  children: "0",
});

describe("workspace forms without the P02 capabilities (fixture)", () => {
  it("returns an honest Spanish unavailable outcome and preserves input", async () => {
    const { service } = fixtureService({}, { withWorkspace: false });
    const outcome = await submitChange(service, form({ ...mutation, ...existingItem }), fresh);
    expect(outcome.kind).toBe("state");
    if (outcome.kind !== "state") return;
    expect(outcome.state).toMatchObject({ tone: "unavailable", code: "capability_unavailable" });
    expect(outcome.state.message).toContain("No se guardó ningún cambio");
    expect(outcome.state.values?.["item.0.departure"]).toBe("2026-12-06");
    expect(outcome.state.values?.reason).toBe(mutation.reason);

    for (const submit of [submitCancel, submitAssign]) {
      const result = await submit(service, form({ ...mutation, confirm: "si" }), fresh);
      expect(result.kind === "state" && result.state.tone).toBe("unavailable");
    }
  });
});

describe("change reservation (fixture)", () => {
  it("submits the full item set with retained IDs, revision, key and reason", async () => {
    const { service, calls } = fixtureService();
    const added = itemFields(1, {
      id: "",
      roomTypeId: "20000000-0000-4000-8000-000000000002",
      roomId: "",
      arrival: "2026-12-01",
      departure: "2026-12-03",
      adults: "3",
      children: "1",
    });
    const outcome = await submitChange(
      service,
      form({ ...mutation, notes: "Nota", ...existingItem, ...added }),
      fresh,
    );
    expect(outcome).toEqual({
      kind: "redirect",
      href: `/reservas/${FIXTURE_RESERVATION.id}?resultado=modificada`,
    });
    expect(calls.changeReservation).toEqual([
      {
        reservationId: FIXTURE_RESERVATION.id,
        expectedRevision: 3,
        idempotencyKey: KEY,
        reason: mutation.reason,
        notes: "Nota",
        items: [
          {
            id: item.id,
            roomTypeId: item.roomTypeId,
            roomId: "",
            arrival: "2026-12-01",
            departure: "2026-12-06",
            adults: "2",
            children: "0",
          },
          {
            roomTypeId: "20000000-0000-4000-8000-000000000002",
            roomId: "",
            arrival: "2026-12-01",
            departure: "2026-12-03",
            adults: "3",
            children: "1",
          },
        ],
      },
    ]);
  });

  it("requires a reason and confirmation before removing rooms", async () => {
    const { service, calls } = fixtureService();
    const noReason = await submitChange(
      service,
      form({ ...mutation, reason: " ", ...existingItem }),
      fresh,
    );
    expect(noReason.kind === "state" && noReason.state.field).toBe("reason");
    const unconfirmed = await submitChange(
      service,
      form({ ...mutation, removedCount: "1", ...existingItem }),
      fresh,
    );
    expect(unconfirmed.kind === "state" && unconfirmed.state.field).toBe("confirmRemoval");
    expect(calls.changeReservation).toBeUndefined();
  });

  it("reports a stale revision with the current one, keeps input and issues a new key", async () => {
    const { service } = fixtureService({
      changeReservation: async () => ({
        status: "conflict",
        code: "stale_revision",
        message: "La reserva cambió mientras la editaba. Revise los datos actuales.",
      }),
    });
    const outcome = await submitChange(
      service,
      form({ ...mutation, expectedRevision: "2", ...existingItem }),
      fresh,
    );
    expect(outcome.kind).toBe("state");
    if (outcome.kind !== "state") return;
    expect(outcome.state).toMatchObject({
      tone: "stale",
      currentRevision: 3,
      idempotencyKey: "fresh-key-0001",
    });
    expect(outcome.state.values).toMatchObject({
      expectedRevision: "2",
      "item.0.departure": "2026-12-06",
      reason: mutation.reason,
    });
  });

  it("keeps the same key after a retryable failure so a repeat resolves once", async () => {
    const { service } = fixtureService({
      changeReservation: async () => ({
        status: "retryable_failure",
        code: "database_error",
        message: "Error",
        correlationId: "c",
      }),
    });
    const outcome = await submitChange(service, form({ ...mutation, ...existingItem }), fresh);
    expect(outcome.kind === "state" && outcome.state.idempotencyKey).toBe(KEY);
  });

  it("shows a replayed submission as already saved", async () => {
    const { service } = fixtureService({
      changeReservation: async () => ({
        status: "ok",
        data: { reservationId: FIXTURE_RESERVATION.id, revision: 4, replayed: true },
      }),
    });
    const outcome = await submitChange(service, form({ ...mutation, ...existingItem }), fresh);
    expect(outcome).toMatchObject({ kind: "redirect", href: expect.stringContaining("repetida") });
  });
});

describe("cancel reservation (fixture)", () => {
  it("requires deliberate confirmation and a reason", async () => {
    const { service, calls } = fixtureService();
    const unconfirmed = await submitCancel(service, form(mutation), fresh);
    expect(unconfirmed.kind === "state" && unconfirmed.state.field).toBe("confirm");
    const confirmed = await submitCancel(service, form({ ...mutation, confirm: "si" }), fresh);
    expect(confirmed).toMatchObject({
      kind: "redirect",
      href: expect.stringContaining("cancelada"),
    });
    expect(calls.cancelReservation).toEqual([
      {
        reservationId: FIXTURE_RESERVATION.id,
        expectedRevision: 3,
        idempotencyKey: KEY,
        reason: mutation.reason,
      },
    ]);
  });
});

describe("assign / room move (fixture)", () => {
  const stay = {
    stayItemId: item.id,
    stayArrival: "2026-12-01",
    stayDeparture: "2026-12-05",
  };
  it("submits an ordered partition of the whole stay for a room move", async () => {
    const { service, calls } = fixtureService();
    const outcome = await submitAssign(
      service,
      form({
        ...mutation,
        ...stay,
        "segment.0.roomId": "room-101",
        "segment.0.departure": "2026-12-03",
        "segment.1.roomId": "room-102",
        "segment.1.departure": "2026-12-05",
      }),
      fresh,
    );
    expect(outcome).toMatchObject({ kind: "redirect", href: expect.stringContaining("asignada") });
    expect(calls.assignReservation).toEqual([
      {
        reservationId: FIXTURE_RESERVATION.id,
        expectedRevision: 3,
        idempotencyKey: KEY,
        reason: mutation.reason,
        stayItemId: item.id,
        segments: [
          { roomId: "room-101", arrival: "2026-12-01", departure: "2026-12-03" },
          { roomId: "room-102", arrival: "2026-12-03", departure: "2026-12-05" },
        ],
      },
    ]);
  });

  it("keeps the entered segments after a room conflict", async () => {
    const { service } = fixtureService({
      assignReservation: async () => ({
        status: "conflict",
        code: "room_unavailable",
        message: "La habitación seleccionada ya está ocupada en esas fechas.",
      }),
    });
    const outcome = await submitAssign(
      service,
      form({
        ...mutation,
        ...stay,
        "segment.0.roomId": "room-101",
        "segment.0.departure": "2026-12-05",
      }),
      fresh,
    );
    expect(outcome.kind).toBe("state");
    if (outcome.kind !== "state") return;
    expect(outcome.state).toMatchObject({ tone: "conflict", code: "room_unavailable" });
    expect(outcome.state.values).toMatchObject({
      "segment.0.roomId": "room-101",
      segmentCount: "1",
    });
  });

  it("rejects a segment without nights before calling the module", async () => {
    const { service, calls } = fixtureService();
    const outcome = await submitAssign(
      service,
      form({
        ...mutation,
        ...stay,
        "segment.0.roomId": "room-101",
        "segment.0.departure": "2026-12-01",
        "segment.1.roomId": "",
        "segment.1.departure": "2026-12-05",
      }),
      fresh,
    );
    expect(outcome.kind === "state" && outcome.state).toMatchObject({
      field: "segment",
      itemIndex: 0,
    });
    expect(calls.assignReservation).toBeUndefined();
  });
});

describe("create multi-room reservation (fixture)", () => {
  it("submits separate stay items and maps item validation to the right room", async () => {
    const { service, calls } = fixtureService();
    const room = (i: number, type: string) =>
      itemFields(i, {
        id: "",
        roomTypeId: type,
        roomId: "",
        arrival: "2026-12-01",
        departure: "2026-12-03",
        adults: "2",
        children: "0",
      });
    const fields = {
      idempotencyKey: KEY,
      fullName: "Grupo Ficticio",
      source: "phone",
      ...room(0, "20000000-0000-4000-8000-000000000001"),
      ...room(1, "20000000-0000-4000-8000-000000000002"),
    };
    await submitCreate(service, form(fields), fresh);
    expect((calls.createReservation?.[0] as { items: unknown[] }).items).toHaveLength(2);

    const failing = fixtureService({
      createReservation: async () => ({
        status: "validation",
        code: "invalid_input",
        message: "La salida debe ser posterior a la llegada.",
        field: "items.1.departure",
        itemIndex: 1,
      }),
    });
    const outcome = await submitCreate(failing.service, form(fields), fresh);
    expect(outcome.kind === "state" && outcome.state).toMatchObject({
      field: "departure",
      itemIndex: 1,
      values: {
        "item.1.roomTypeId": "20000000-0000-4000-8000-000000000002",
        fullName: "Grupo Ficticio",
      },
    });
  });
});
