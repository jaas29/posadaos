import type { PostgrestError } from "@supabase/supabase-js";
import { describe, expect, it } from "vitest";
import { createReservationInputSchema } from "@/contracts/reservations";
import { mapReservationError, parseDateRange } from "@/modules/reservations";

const validInput = {
  idempotencyKey: "0d4f0a3e-1111-4222-8333-444455556666",
  guest: { fullName: "  Persona Ficticia  ", email: "", phone: "" },
  items: [
    {
      roomTypeId: "20000000-0000-4000-8000-000000000001",
      roomId: "",
      arrival: "2027-03-01",
      departure: "2027-03-03",
      adults: "2",
      children: "0",
    },
  ],
};

function pgError(
  code: string,
  message: string,
  details: string | null = null,
  hint: string | null = null,
) {
  return { code, message, details, hint, name: "PostgrestError" } as unknown as PostgrestError;
}

describe("create reservation input", () => {
  it("normalizes optional form fields", () => {
    const parsed = createReservationInputSchema.parse(validInput);
    expect(parsed.guest).toEqual({
      fullName: "Persona Ficticia",
      email: undefined,
      phone: undefined,
    });
    expect(parsed.items[0]).toMatchObject({ roomId: undefined, adults: 2, children: 0 });
    expect(parsed.source).toBe("direct");
  });

  it("rejects departure on or before arrival with a Spanish message", () => {
    const result = createReservationInputSchema.safeParse({
      ...validInput,
      items: [{ ...validInput.items[0], departure: "2027-03-01" }],
    });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.message).toBe("La salida debe ser posterior a la llegada.");
  });
});

describe("database error mapping", () => {
  it("maps inventory conflicts with their shortage details", () => {
    const result = mapReservationError(
      pgError(
        "PT409",
        "inventory_unavailable",
        '[{"night":"2027-03-01","available":0,"requested":1}]',
      ),
    );
    expect(result).toMatchObject({ status: "conflict", code: "inventory_unavailable" });
    expect(result.status === "conflict" && result.details).toEqual([
      { night: "2027-03-01", available: 0, requested: 1 },
    ]);
  });

  it("maps permission, validation and unknown failures explicitly", () => {
    expect(mapReservationError(pgError("PT403", "permission_denied"))).toMatchObject({
      status: "denied",
      code: "permission_denied",
    });
    expect(
      mapReservationError(pgError("PT422", "validation_failed", "occupancy_exceeded", "0")),
    ).toMatchObject({ status: "validation", code: "occupancy_exceeded", itemIndex: 0 });
    const unknown = mapReservationError(pgError("08006", "connection failure"));
    expect(unknown.status).toBe("retryable_failure");
  });

  it("parses Postgres half-open date ranges", () => {
    expect(parseDateRange("[2026-10-30,2026-11-02)")).toEqual({
      arrival: "2026-10-30",
      departure: "2026-11-02",
    });
  });
});
