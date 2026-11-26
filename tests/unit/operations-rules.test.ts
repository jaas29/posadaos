import { describe, expect, it } from "vitest";
import type { LocalDate } from "@/contracts/dates";
import type { CalendarEntry } from "@/contracts/reservations";
import {
  blockConflicts,
  blockRangeSchema,
  createTaskSchema,
  mapOperationsError,
  readinessSchema,
  taskActionSchema,
} from "@/modules/operations";

const d = (v: string) => v as LocalDate;
const KEY = "ops-test-key-0001";
const ROOM = "30000000-0000-4000-8000-000000000001";
const TASK = "50000000-0000-4000-8000-000000000001";
const pg = (code: string, message: string, details = "") => ({ code, message, details, hint: "" });

describe("task input", () => {
  it("requires a room for cleaning but not for maintenance", () => {
    const base = { idempotencyKey: KEY, title: "Limpiar", roomId: "" };
    const cleaning = createTaskSchema.safeParse({ ...base, kind: "cleaning" });
    expect(cleaning.success).toBe(false);
    expect(cleaning.error?.issues[0]?.message).toBe(
      "Una tarea de limpieza necesita una habitación.",
    );
    const maintenance = createTaskSchema.parse({
      ...base,
      kind: "maintenance",
      title: "  Revisar bomba  ",
    });
    expect(maintenance).toMatchObject({
      roomId: undefined,
      title: "Revisar bomba",
    });
  });

  it("requires reasons for cancel/reopen and an explicit assignee choice", () => {
    const base = { taskId: TASK, expectedRevision: 2, idempotencyKey: KEY };
    expect(
      taskActionSchema.safeParse({ ...base, action: "cancel" }).error?.issues[0]?.message,
    ).toBe("Indique el motivo.");
    expect(taskActionSchema.safeParse({ ...base, action: "complete" }).success).toBe(true);
    expect(taskActionSchema.safeParse({ ...base, action: "assign" }).success).toBe(false);
    expect(
      taskActionSchema.safeParse({ ...base, action: "assign", assigneeMembershipId: null }).success,
    ).toBe(true);
  });
});

describe("out-of-service range", () => {
  const base = { idempotencyKey: KEY, roomId: ROOM, reason: "Fuga de agua" };
  it("uses half-open nights and rejects empty, inverted and over-long ranges", () => {
    expect(
      blockRangeSchema.safeParse({ ...base, arrival: "2026-12-01", departure: "2026-12-02" })
        .success,
    ).toBe(true);
    expect(
      blockRangeSchema.safeParse({ ...base, arrival: "2026-12-01", departure: "2026-12-01" })
        .success,
    ).toBe(false);
    expect(
      blockRangeSchema.safeParse({ ...base, arrival: "2026-12-05", departure: "2026-12-01" })
        .success,
    ).toBe(false);
    const long = blockRangeSchema.safeParse({
      ...base,
      arrival: "2026-01-01",
      departure: "2027-01-03",
    });
    expect(long.error?.issues[0]?.message).toBe("El bloqueo no puede superar 366 noches.");
    expect(
      blockRangeSchema.safeParse({ ...base, arrival: "2026-02-30", departure: "2026-03-02" })
        .success,
    ).toBe(false);
  });

  it("requires a reason for readiness decisions", () => {
    expect(
      readinessSchema.safeParse({ idempotencyKey: KEY, roomId: ROOM, state: "clean", reason: " " })
        .success,
    ).toBe(false);
  });
});

describe("conflicting stays", () => {
  const entry = (o: Partial<CalendarEntry>): CalendarEntry => ({
    stayItemId: "s1",
    reservationId: "r1",
    code: "R-000001",
    status: "confirmed",
    guestName: "Persona Ficticia",
    roomTypeId: "t1",
    roomId: ROOM,
    arrival: d("2026-12-01"),
    departure: d("2026-12-03"),
    stayArrival: d("2026-12-01"),
    stayDeparture: d("2026-12-03"),
    adults: 2,
    children: 0,
    ...o,
  });
  const room = { id: ROOM, roomTypeId: "t1" };
  it("keeps half-open overlap: a stay ending on the first blocked night does not conflict", () => {
    const entries = [
      entry({}),
      entry({
        stayItemId: "s2",
        reservationId: "r2",
        arrival: d("2026-11-28"),
        departure: d("2026-12-01"),
      }),
      entry({ stayItemId: "s3", reservationId: "r3", roomId: null }),
      entry({ stayItemId: "s4", reservationId: "r4", roomId: "other" }),
    ];
    const range = { arrival: d("2026-12-01"), departure: d("2026-12-02") };
    expect(blockConflicts(entries, room, range, false).map((c) => c.reservationId)).toEqual(["r1"]);
    expect(blockConflicts(entries, room, range, true).map((c) => c.reservationId)).toEqual([
      "r1",
      "r3",
    ]);
  });
});

describe("error mapping", () => {
  it("returns specific Spanish outcomes", () => {
    expect(
      mapOperationsError(pg("PT422", "validation_failed", "transition_invalid")),
    ).toMatchObject({
      status: "validation",
      message: "El estado actual de la tarea no permite esta acción.",
    });
    expect(mapOperationsError(pg("PT409", "stale_revision")).message).toContain("La tarea cambió");
    expect(mapOperationsError(pg("PT404", "task_not_found"))).toMatchObject({
      status: "not_found",
    });
    expect(mapOperationsError(pg("PT403", "permission_denied"))).toMatchObject({
      status: "denied",
    });
    expect(mapOperationsError(pg("PT409", "room_unavailable"))).toMatchObject({
      status: "conflict",
      code: "room_unavailable",
    });
  });
});
