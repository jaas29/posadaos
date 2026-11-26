// P09 real-database checks through the public experiences service, which posts charges only
// through the finance module's public interface. Fictional catalog from supabase/seed.sql.
// No supplier is contacted anywhere in this suite.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { addDays, type LocalDate } from "@/contracts/dates";
import type { OperationResult } from "@/contracts/result";
import { createExperienceService } from "@/modules/experiences";
import { createFinanceService } from "@/modules/finance";
import {
  adminDb,
  clearReservations,
  futureNight,
  newKey,
  signedIn,
  stay,
  TYPES,
  USERS,
  VOLCAN,
} from "./helpers";

const ITEMS = {
  volcano: "51000000-0000-4000-8000-000000000001", // USD 65.00 per person, cost 50.00, cap 12
  waterfall: "51000000-0000-4000-8000-000000000003", // manual charge policy
  sierraClara: "51000000-0000-4000-8000-000000000004", // USD 180.00 per service
} as const;

const db = adminDb();
type Session = Awaited<ReturnType<typeof signedIn>>;
let reception: Session;
let owner: Session;
let other: Session;

const fin = (s: Session) => createFinanceService(s.client, s.actor);
const exp = (s: Session) =>
  createExperienceService(s.client, s.actor, { finance: fin(s), reservations: s.service });

function ok<T>(result: OperationResult<T>): T {
  expect(result.status, JSON.stringify(result)).toBe("ok");
  if (result.status !== "ok") throw new Error(JSON.stringify(result));
  return result.data;
}

let offset = 0;
async function stayFor(nights = 4): Promise<{ id: string; arrival: LocalDate }> {
  offset += 10;
  const arrival = futureNight(reception.actor, offset);
  const created = ok(
    await reception.service.createReservation({
      idempotencyKey: newKey("exp-stay"),
      source: "phone",
      guest: { fullName: "Huésped Ficticio Tours", email: "tours@example.test" },
      items: [stay(TYPES.standard, arrival, addDays(arrival, nights))],
    }),
  );
  return { id: created.reservationId, arrival };
}

async function requestTour(
  s: Session,
  reservationId: string,
  serviceDate: LocalDate,
  extra: Partial<{ itemId: string; pax: number; startTime: string }> = {},
) {
  return exp(s).request({
    idempotencyKey: newKey("exp-request"),
    reservationId,
    itemId: extra.itemId ?? ITEMS.volcano,
    serviceDate,
    startTime: extra.startTime ?? "08:00",
    pax: extra.pax ?? 2,
  });
}

async function entries(reservationId: string) {
  const { rows } = await db.query<{
    kind: string;
    amount_minor: string;
    reverses_entry_id: string | null;
  }>(
    `select e.kind::text, e.amount_minor::text, e.reverses_entry_id from public.financial_entries e
     join public.folios f on f.id = e.folio_id where f.reservation_id = $1 order by e.occurred_at, e.id`,
    [reservationId],
  );
  return rows;
}

async function balance(s: Session, reservationId: string) {
  const summary = ok(await fin(s).getReservationFinancialSummary(reservationId));
  return summary.folios.find((f) => f.currency === "USD")?.balanceMinor ?? null;
}

beforeAll(async () => {
  reception = await signedIn(USERS.reception);
  owner = await signedIn(USERS.owner);
  other = await signedIn(USERS.otherReception);
});
beforeEach(async () => {
  await clearReservations(db);
  await db.query("truncate public.finance_requests, public.experience_requests cascade");
  await db.query("delete from public.membership_grants where permission = 'finance.reverse'");
});
afterAll(async () => {
  await db.end();
});

describe("request and supplier confirmation", () => {
  it("snapshots price, supplier and pickup; pending until the supplier confirms", async () => {
    const { id, arrival } = await stayFor();
    const created = ok(await requestTour(reception, id, addDays(arrival, 1), { pax: 3 }));
    expect(created).toMatchObject({ status: "requested", revision: 1, replayed: false });
    const booking = ok(await exp(reception).getBooking(created.bookingId));
    expect(booking).toMatchObject({
      status: "requested",
      itemName: "Caminata al mirador",
      supplierName: "Aventuras Volcán Demo",
      unitPriceMinor: "6500",
      totalMinor: "19500",
      supplierCostTotalMinor: "15000",
      currency: "USD",
      pickupLocation: "Recepción del hotel",
      chargeEntryId: null,
    });
    expect(booking.events.map((e) => e.action)).toEqual(["requested"]);
    // A pending request posts nothing.
    expect(await entries(id)).toEqual([]);
  });

  it("posts the folio charge exactly once under a double submit", async () => {
    const { id, arrival } = await stayFor();
    const { bookingId } = ok(await requestTour(reception, id, addDays(arrival, 1)));
    const key = newKey("exp-confirm");
    const input = {
      idempotencyKey: key,
      bookingId,
      expectedRevision: 1,
      supplierReference: "AAD-1",
    };
    // Same form submitted twice at once, plus a second staff member's competing confirm.
    const [a, b, c] = await Promise.all([
      exp(reception).confirm(input),
      exp(reception).confirm(input),
      exp(owner).confirm({ ...input, idempotencyKey: newKey("exp-confirm-other") }),
    ]);
    // Whichever confirm wins, every successful outcome reports the same single entry; the
    // losers are refused because the booking is no longer pending.
    const confirmed = [a, b, c].filter((r) => r.status === "ok");
    expect(confirmed.length).toBeGreaterThanOrEqual(1);
    const entryIds = new Set(
      confirmed.map((r) => {
        const data = ok(r);
        expect(data.charge.state).toBe("posted");
        return data.charge.state === "posted" ? data.charge.entryId : null;
      }),
    );
    expect(entryIds.size).toBe(1);
    for (const r of [a, b, c]) {
      if (r.status !== "ok") expect(["transition_invalid", "stale_revision"]).toContain(r.code);
    }

    // A sequential re-submit of the reception form replays instead of posting again.
    if (a.status === "ok") {
      const replay = ok(await exp(reception).confirm(input));
      expect(replay.replayed).toBe(true);
      expect(replay.charge).toMatchObject({ state: "posted", replayed: true });
    }

    // Retrying the charge (e.g. the staff "Registrar cargo" button) replays as well.
    const retry = ok(await exp(reception).postCharge(bookingId));
    expect(retry.replayed).toBe(true);

    const rows = await entries(id);
    expect(rows).toEqual([{ kind: "charge", amount_minor: "13000", reverses_entry_id: null }]);
    expect(await balance(reception, id)).toBe("13000");
    const booking = ok(await exp(reception).getBooking(bookingId));
    expect(booking.status).toBe("confirmed");
    expect(booking.supplierReference).toBe("AAD-1");
    expect(booking.events.map((e) => e.action)).toEqual([
      "requested",
      "confirmed",
      "charge_posted",
    ]);
    const { rows: linked } = await db.query(
      `select e.source_reference from public.financial_entries e where e.id = $1`,
      [booking.chargeEntryId],
    );
    expect(linked[0].source_reference).toBe(`experiencia:${bookingId}`);
  });

  it("re-submitting the same confirmation form replays without a second charge", async () => {
    const { id, arrival } = await stayFor();
    const { bookingId } = ok(await requestTour(reception, id, addDays(arrival, 1), { pax: 1 }));
    const input = {
      idempotencyKey: newKey("exp-confirm"),
      bookingId,
      expectedRevision: 1,
      supplierReference: "AAD-2",
    };
    const first = ok(await exp(reception).confirm(input));
    const second = ok(await exp(reception).confirm(input));
    expect(first).toMatchObject({ replayed: false, charge: { state: "posted", replayed: false } });
    expect(second).toMatchObject({ replayed: true, charge: { state: "posted", replayed: true } });
    expect(await entries(id)).toEqual([
      { kind: "charge", amount_minor: "6500", reverses_entry_id: null },
    ]);
  });

  it("a manual-policy item is confirmed without charge until staff posts it", async () => {
    const { id, arrival } = await stayFor();
    const { bookingId } = ok(
      await requestTour(reception, id, addDays(arrival, 2), { itemId: ITEMS.waterfall }),
    );
    const confirmed = ok(
      await exp(reception).confirm({
        idempotencyKey: newKey("c"),
        bookingId,
        expectedRevision: 1,
        supplierReference: "CAT-9",
      }),
    );
    expect(confirmed.charge.state).toBe("manual_policy");
    expect(await entries(id)).toEqual([]);
    ok(await exp(reception).postCharge(bookingId));
    ok(await exp(reception).postCharge(bookingId));
    expect(await entries(id)).toEqual([
      { kind: "charge", amount_minor: "7000", reverses_entry_id: null },
    ]);
  });

  it("a forged charge link is rejected by the database", async () => {
    const { id, arrival } = await stayFor();
    const { bookingId } = ok(await requestTour(reception, id, addDays(arrival, 1)));
    ok(
      await exp(reception).confirm({
        idempotencyKey: newKey("c"),
        bookingId,
        expectedRevision: 1,
        supplierReference: "X-1",
      }),
    );
    // An unrelated manual charge on the same folio cannot be linked as the tour charge.
    const folioId = ok(await fin(reception).getReservationFinancialSummary(id)).folios[0]!.folioId;
    const manual = ok(
      await fin(reception).postEntry({
        idempotencyKey: newKey("manual"),
        folioId,
        kind: "charge",
        amountMinor: "13000",
        currency: "USD",
        description: "Cargo manual",
        reason: "Prueba",
      }),
    );
    const { error } = await reception.client.rpc("experiences_mutate", {
      p_property_id: VOLCAN,
      p_action: "record_charge",
      p_idempotency_key: newKey("forge"),
      p_payload: { booking_id: bookingId, folio_id: folioId, entry_id: manual.entryId },
    });
    expect(error).toMatchObject({ code: "PT422", details: "charge_entry_invalid" });
  });
});

describe("decline path", () => {
  it("a supplier decline closes the request with a reason and never charges", async () => {
    const { id, arrival } = await stayFor();
    const { bookingId } = ok(
      await requestTour(reception, id, addDays(arrival, 0), {
        itemId: ITEMS.sierraClara,
        startTime: "14:30",
      }),
    );
    const noReason = await exp(reception).decline({
      idempotencyKey: newKey("d"),
      bookingId,
      expectedRevision: 1,
      reason: " ",
    });
    expect(noReason).toMatchObject({ status: "validation", message: "Indique el motivo." });
    const declined = ok(
      await exp(reception).decline({
        idempotencyKey: newKey("d"),
        bookingId,
        expectedRevision: 1,
        reason: "Proveedor sin vehículo ese día",
      }),
    );
    expect(declined.status).toBe("declined");
    const late = await exp(reception).confirm({
      idempotencyKey: newKey("c"),
      bookingId,
      expectedRevision: 2,
      supplierReference: "TARDE",
    });
    expect(late).toMatchObject({ status: "validation", code: "transition_invalid" });
    expect(await exp(reception).postCharge(bookingId)).toMatchObject({
      status: "validation",
      code: "charge_requires_confirmation",
    });
    expect(await entries(id)).toEqual([]);
    const booking = ok(await exp(reception).getBooking(bookingId));
    expect(booking.events.map((e) => [e.action, e.reason])).toEqual([
      ["requested", null],
      ["declined", "Proveedor sin vehículo ese día"],
    ]);
    // Declined seats no longer count against capacity.
    ok(
      await requestTour(reception, id, addDays(arrival, 0), {
        itemId: ITEMS.sierraClara,
        startTime: "14:30",
        pax: 6,
      }),
    );
  });
});

describe("cancellation never refunds", () => {
  it("cancel keeps the charge; reversal is an explicit finance-permission action", async () => {
    const { id, arrival } = await stayFor();
    const { bookingId } = ok(await requestTour(reception, id, addDays(arrival, 1)));
    ok(
      await exp(reception).confirm({
        idempotencyKey: newKey("c"),
        bookingId,
        expectedRevision: 1,
        supplierReference: "AAD-7",
      }),
    );
    const cancelled = ok(
      await exp(reception).cancel({
        idempotencyKey: newKey("x"),
        bookingId,
        expectedRevision: 3,
        reason: "Huésped cambió de planes",
      }),
    );
    expect(cancelled.status).toBe("cancelled");
    // Charge untouched, no refund or reversal entry, balance unchanged.
    expect(await entries(id)).toEqual([
      { kind: "charge", amount_minor: "13000", reverses_entry_id: null },
    ]);
    expect(await balance(reception, id)).toBe("13000");

    // Reception lacks finance.reverse: explicit Spanish denial from the finance module.
    const denied = await exp(reception).reverseCharge({
      idempotencyKey: newKey("r"),
      bookingId,
      reason: "Cancelación aceptada",
    });
    expect(denied).toMatchObject({ status: "denied", code: "permission_denied" });
    if (denied.status === "denied") expect(denied.message).toMatch(/permiso/);
    expect(await entries(id)).toHaveLength(1);

    // The owner reverses explicitly; a repeat does not reverse twice.
    const formKey = newKey("r");
    const [r1, r2] = await Promise.all([
      exp(owner).reverseCharge({
        idempotencyKey: formKey,
        bookingId,
        reason: "Cancelación aceptada",
      }),
      exp(owner).reverseCharge({
        idempotencyKey: formKey,
        bookingId,
        reason: "Cancelación aceptada",
      }),
    ]);
    ok(r1);
    ok(r2);
    const again = ok(
      await exp(owner).reverseCharge({
        idempotencyKey: newKey("r"),
        bookingId,
        reason: "Otra vez",
      }),
    );
    expect(again.replayed).toBe(true);
    const rows = await entries(id);
    expect(rows.map((r) => [r.kind, r.amount_minor])).toEqual([
      ["charge", "13000"],
      ["reversal", "-13000"],
    ]);
    expect(await balance(owner, id)).toBe("0");
    const booking = ok(await exp(owner).getBooking(bookingId));
    expect(booking.events.map((e) => e.action)).toEqual([
      "requested",
      "confirmed",
      "charge_posted",
      "cancelled",
      "charge_reversed",
    ]);
  });

  it("a confirmed booking cannot be reversed before it is cancelled", async () => {
    const { id, arrival } = await stayFor();
    const { bookingId } = ok(await requestTour(reception, id, addDays(arrival, 1)));
    ok(
      await exp(reception).confirm({
        idempotencyKey: newKey("c"),
        bookingId,
        expectedRevision: 1,
        supplierReference: "AAD-8",
      }),
    );
    expect(
      await exp(owner).reverseCharge({ idempotencyKey: newKey("r"), bookingId, reason: "x" }),
    ).toMatchObject({ status: "validation", code: "reverse_requires_cancellation" });
  });

  it("the audit trail is append-only", async () => {
    const { id, arrival } = await stayFor();
    ok(await requestTour(reception, id, addDays(arrival, 1)));
    await expect(
      db.query("update public.experience_booking_events set reason = 'x'"),
    ).rejects.toThrow(/experience_history_immutable/);
  });
});

describe("rules, permissions and property scoping", () => {
  it("enforces stay window, capacity and stale revisions in the database", async () => {
    const { id, arrival } = await stayFor(3);
    expect(await requestTour(reception, id, addDays(arrival, 5))).toMatchObject({
      status: "validation",
      code: "service_date_outside_stay",
    });
    // Departure day is allowed (airport transfer out).
    ok(await requestTour(reception, id, addDays(arrival, 3), { itemId: ITEMS.sierraClara }));
    ok(await requestTour(reception, id, addDays(arrival, 1), { pax: 10 }));
    const full = await requestTour(reception, id, addDays(arrival, 1), { pax: 3 });
    expect(full).toMatchObject({ status: "validation", code: "experience_capacity_exceeded" });
    // Another departure time has its own capacity.
    const { bookingId } = ok(
      await requestTour(reception, id, addDays(arrival, 1), { pax: 3, startTime: "13:00" }),
    );
    const changed = ok(
      await exp(reception).change({
        idempotencyKey: newKey("ch"),
        bookingId,
        expectedRevision: 1,
        serviceDate: addDays(arrival, 2),
        startTime: "13:00",
        pax: 4,
      }),
    );
    expect(changed.revision).toBe(2);
    expect(ok(await exp(reception).getBooking(bookingId)).totalMinor).toBe("26000");
    expect(
      await exp(reception).change({
        idempotencyKey: newKey("ch"),
        bookingId,
        expectedRevision: 1,
        serviceDate: addDays(arrival, 2),
        startTime: "13:00",
        pax: 1,
      }),
    ).toMatchObject({ status: "conflict", code: "stale_revision" });
  });

  it("staff of another property cannot read or act on this property's bookings", async () => {
    const { id, arrival } = await stayFor();
    const { bookingId } = ok(await requestTour(reception, id, addDays(arrival, 1)));
    expect(await exp(other).getBooking(bookingId)).toMatchObject({
      status: "not_found",
      message: "La solicitud de experiencia no existe en este hotel.",
    });
    expect(
      await exp(other).confirm({
        idempotencyKey: newKey("c"),
        bookingId,
        expectedRevision: 1,
        supplierReference: "INTRUSO",
      }),
    ).toMatchObject({ status: "not_found" });
    // Direct RPC naming the other property is denied by the database.
    const { error } = await other.client.rpc("experiences_mutate", {
      p_property_id: VOLCAN,
      p_action: "confirm",
      p_idempotency_key: newKey("direct"),
      p_payload: { booking_id: bookingId, expected_revision: 1, supplier_reference: "X" },
    });
    expect(error).toMatchObject({ code: "PT403", message: "permission_denied" });
    const { data } = await other.client
      .from("experience_bookings")
      .select("id")
      .eq("id", bookingId);
    expect(data).toEqual([]);
    expect(ok(await exp(reception).getBooking(bookingId)).status).toBe("requested");
  });

  it("catalog configuration is owner-only and does not rewrite existing bookings", async () => {
    const denied = await exp(reception).createSupplier({
      idempotencyKey: newKey("sup"),
      name: "Proveedor no autorizado",
    });
    expect(denied).toMatchObject({ status: "denied", code: "permission_denied" });

    const { id, arrival } = await stayFor();
    const { bookingId } = ok(await requestTour(reception, id, addDays(arrival, 1)));
    const catalog = ok(await exp(owner).listCatalog());
    const item = catalog.find((i) => i.id === ITEMS.volcano)!;
    const { rows: snapshot } = await db.query(
      "select * from public.experience_items where id = $1",
      [ITEMS.volcano],
    );
    try {
      ok(
        await exp(owner).updateItem({
          idempotencyKey: newKey("upd"),
          itemId: item.id,
          expectedRevision: item.revision,
          supplierId: item.supplierId,
          kind: item.kind,
          name: item.name,
          description: item.description ?? undefined,
          priceMinor: "9900",
          currency: item.currency,
          pricingUnit: item.pricingUnit,
          supplierCostMinor: item.supplierCostMinor ?? undefined,
          capacity: item.capacity,
          durationMinutes: item.durationMinutes ?? undefined,
          defaultPickup: item.defaultPickup ?? undefined,
          pickupNotes: item.pickupNotes ?? undefined,
          chargePolicy: item.chargePolicy,
          active: true,
        }),
      );
      const updated = ok(await exp(owner).listCatalog()).find((i) => i.id === ITEMS.volcano)!;
      expect(updated).toMatchObject({ priceMinor: "9900", defaultPickup: item.defaultPickup });
      expect(ok(await exp(reception).getBooking(bookingId)).unitPriceMinor).toBe("6500");
      // A stale edit is refused.
      expect(
        await exp(owner).updateItem({
          idempotencyKey: newKey("upd"),
          itemId: item.id,
          expectedRevision: item.revision,
          supplierId: item.supplierId,
          kind: item.kind,
          name: item.name,
          priceMinor: "1",
          currency: item.currency,
          pricingUnit: item.pricingUnit,
          capacity: item.capacity,
          chargePolicy: item.chargePolicy,
          active: true,
        }),
      ).toMatchObject({ status: "conflict", code: "stale_revision" });
    } finally {
      const row = snapshot[0];
      await db.query(
        `update public.experience_items set price_minor = $2, description = $3, default_pickup = $4,
           pickup_notes = $5, duration_minutes = $6, supplier_cost_minor = $7, active = $8,
           revision = revision + 1 where id = $1`,
        [
          ITEMS.volcano,
          row.price_minor,
          row.description,
          row.default_pickup,
          row.pickup_notes,
          row.duration_minutes,
          row.supplier_cost_minor,
          row.active,
        ],
      );
    }
  });
});
