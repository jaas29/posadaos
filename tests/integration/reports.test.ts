// P17 real-database checks: fictional facts are written directly (superuser, test only),
// then read through the public reporting service as the signed-in owner. Expected values
// are computed by hand in the comments (docs/REPORTS.md definitions), not by the code.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { LocalDate } from "@/contracts/dates";
import { createReportingService } from "@/modules/reporting";
import { adminDb, clearReservations, signedIn, TYPES, USERS, VOLCAN } from "./helpers";

const db = adminDb();
const OWNER_ID = "40000000-0000-4000-8000-000000000001";
const RECEPTION_ID = "40000000-0000-4000-8000-000000000002";
const R = {
  r101: "30000000-0000-4000-8000-000000000001",
  r102: "30000000-0000-4000-8000-000000000002",
  c1: "30000000-0000-4000-8000-000000000004",
  c2: "30000000-0000-4000-8000-000000000005",
};
const TZ = "America/Costa_Rica";
const d = (v: string) => v as LocalDate;
const QUERY = { from: d("2026-03-01"), to: d("2026-03-05"), on: d("2026-03-02") };

type Session = Awaited<ReturnType<typeof signedIn>>;
let owner: Session;
let reception: Session;
let otherReception: Session;
let n = 0;
const uuid = (prefix: string) => `${prefix}-0000-4000-8000-${String(++n).padStart(12, "0")}`;
const local = (ts: string) => `('${ts}'::timestamp at time zone '${TZ}')`;

async function reservation(
  code: string,
  status: string,
  source: string,
  currency = "USD",
  extra: { holdExpiresAt?: string } = {},
) {
  const guest = uuid("71000000");
  await db.query(`insert into public.guests(id, property_id, full_name) values($1, $2, $3)`, [
    guest,
    VOLCAN,
    `Huésped ficticio ${code}`,
  ]);
  const id = uuid("72000000");
  await db.query(
    `insert into public.reservations(id, property_id, code, status, source, primary_guest_id, currency,
       idempotency_key, request_hash, created_by, hold_expires_at)
     values($1, $2, $3, $4, $5, $6, $7, $8, 'h', $9, $10)`,
    [
      id,
      VOLCAN,
      code,
      status,
      source,
      guest,
      currency,
      `fixture-${code}`,
      OWNER_ID,
      extra.holdExpiresAt ?? null,
    ],
  );
  return id;
}

async function item(
  reservationId: string,
  type: string,
  arrival: string,
  departure: string,
  room: string | null,
  price?: { currency: string; nightly: [string, string][] },
) {
  const id = uuid("73000000");
  await db.query(
    `insert into public.stay_items(id, property_id, reservation_id, room_type_id, arrival, departure, adults)
     values($1, $2, $3, $4, $5, $6, 2)`,
    [id, VOLCAN, reservationId, type, arrival, departure],
  );
  await db.query(
    `insert into public.room_assignments(property_id, stay_item_id, room_id, nights, created_by)
     values($1, $2, $3, daterange($4::date, $5::date, '[)'), $6)`,
    [VOLCAN, id, room, arrival, departure, OWNER_ID],
  );
  if (price) {
    const snapshot = { nightly: price.nightly.map(([date, room_minor]) => ({ date, room_minor })) };
    await db.query(
      `insert into public.stay_price_snapshots(property_id, reservation_id, stay_item_id, reservation_revision,
         rate_plan_id, rate_plan_revision, currency, total_minor, snapshot, accepted_by)
       values($1, $2, $3, 1, gen_random_uuid(), 1, $4, $5, $6, $7)`,
      [
        VOLCAN,
        reservationId,
        id,
        price.currency,
        price.nightly.reduce((s, [, v]) => s + Number(v), 0),
        snapshot,
        OWNER_ID,
      ],
    );
  }
  return id;
}

async function folio(reservationId: string, currency: string) {
  const { rows } = await db.query<{ id: string }>(
    `insert into public.folios(property_id, reservation_id, currency) values($1, $2, $3) returning id`,
    [VOLCAN, reservationId, currency],
  );
  return rows[0]!.id;
}

async function entry(
  folioId: string,
  kind: string,
  amount: string,
  currency: string,
  at: string,
  reverses?: string,
) {
  const { rows } = await db.query<{ id: string }>(
    `insert into public.financial_entries(property_id, folio_id, kind, amount_minor, currency, description,
       reverses_entry_id, created_by, occurred_at, reason, payment_method)
     values($1, $2, $3::text::public.financial_entry_kind, $4, $5, 'Asiento ficticio', $6, $7, ${local(at)}, 'prueba',
       case when $3::text in ('payment', 'refund') then 'cash' end)
     returning id`,
    [VOLCAN, folioId, kind, amount, currency, reverses ?? null, OWNER_ID],
  );
  return rows[0]!.id;
}

async function cancelEvent(reservationId: string, action: string, at: string) {
  await db.query(
    `insert into public.audit_events(property_id, actor_id, action, record_type, record_id, occurred_at)
     values($1, $2, $3, 'reservation', $4, ${local(at)})`,
    [VOLCAN, OWNER_ID, action, reservationId],
  );
}

async function block(room: string, arrival: string, departure: string, releasedAt: string | null) {
  await db.query(
    `insert into public.inventory_blocks(property_id, room_id, arrival, departure, reason, created_by, released_at)
     values($1, $2, $3, $4, 'Mantenimiento ficticio', $5, ${releasedAt ? local(releasedAt) : "null"})`,
    [VOLCAN, room, arrival, departure, OWNER_ID],
  );
}

async function resetFixture() {
  await clearReservations(db);
  await db.query(
    `truncate public.operations_task_events, public.operations_tasks, public.operations_requests,
       public.room_readiness_records, public.room_turnover_needs cascade`,
  );
}

beforeAll(async () => {
  owner = await signedIn(USERS.owner);
  reception = await signedIn(USERS.reception);
  otherReception = await signedIn(USERS.otherReception);
  await resetFixture();

  // Volcán has 6 active rooms (101, 102, 103, C1, C2, S1). Range nights 03-01..03-04.
  // Blocks: C1 nights 03-02,03-03; C2 03-01 only (released 03-02); 101 released before start.
  await block(R.c1, "2026-03-02", "2026-03-04", null);
  await block(R.c2, "2026-03-01", "2026-03-03", "2026-03-02 09:00");
  await block(R.r101, "2026-03-01", "2026-03-03", "2026-02-25 09:00");

  const A = await reservation("FX-A", "confirmed", "direct");
  await item(A, TYPES.standard, "2026-02-27", "2026-03-03", R.r101, {
    currency: "USD",
    nightly: [
      ["2026-02-27", "10000"],
      ["2026-02-28", "10000"],
      ["2026-03-01", "10000"],
      ["2026-03-02", "10000"],
    ],
  });
  const B = await reservation("FX-B", "in_house", "booking_com");
  await item(B, TYPES.standard, "2026-03-02", "2026-03-06", R.r102, {
    currency: "USD",
    nightly: [
      ["2026-03-02", "12000"],
      ["2026-03-03", "12000"],
      ["2026-03-04", "15000"],
      ["2026-03-05", "15000"],
    ],
  });
  await item(B, TYPES.standard, "2026-03-03", "2026-03-05", R.r101, {
    currency: "USD",
    nightly: [
      ["2026-03-03", "9000"],
      ["2026-03-04", "9000"],
    ],
  });
  const C = await reservation("FX-C", "confirmed", "expedia", "CRC");
  await item(C, TYPES.family, "2026-03-03", "2026-03-05", R.c2, {
    currency: "CRC",
    nightly: [
      ["2026-03-03", "2500000"],
      ["2026-03-04", "2600000"],
    ],
  });
  const D = await reservation("FX-D", "cancelled", "direct");
  await item(D, TYPES.family, "2026-03-01", "2026-03-02", null, {
    currency: "USD",
    nightly: [["2026-03-01", "50000"]],
  });
  await cancelEvent(D, "reservation.cancel", "2026-03-01 18:00");
  const E = await reservation("FX-E", "no_show", "phone");
  await item(E, TYPES.family, "2026-03-02", "2026-03-04", null);
  const F = await reservation("FX-F", "checked_out", "walk_in");
  await item(F, TYPES.standard, "2026-03-01", "2026-03-02", R.r102);
  const G = await reservation("FX-G", "pending", "direct", "USD", {
    holdExpiresAt: "2999-01-01T00:00:00Z",
  });
  await item(G, TYPES.standard, "2026-03-04", "2026-03-05", null);
  const H = await reservation("FX-H", "cancelled", "other");
  await item(H, TYPES.standard, "2026-03-04", "2026-03-05", null);
  // 23:30 local on 03-02 is 05:30 UTC on 03-03: the local date (03-02) must win.
  await cancelEvent(H, "reservation.hold_expired", "2026-03-02 23:30");
  const I = await reservation("FX-I", "confirmed", "direct");
  await item(I, TYPES.standard, "2026-03-05", "2026-03-06", R.r101);

  // Ledger (local transaction times).
  const fa = await folio(A, "USD");
  await entry(fa, "charge", "40000", "USD", "2026-03-01 10:00");
  await entry(fa, "tax", "1300", "USD", "2026-03-01 10:00");
  await entry(fa, "payment", "-40000", "USD", "2026-03-02 10:00");
  await entry(fa, "payment", "-99999", "USD", "2026-03-05 00:30"); // outside the range
  const fb = await folio(B, "USD");
  const p3 = await entry(fb, "payment", "-30000", "USD", "2026-03-03 10:00");
  await entry(fb, "reversal", "30000", "USD", "2026-03-04 10:00", p3);
  await entry(fb, "payment", "-25000", "USD", "2026-03-04 10:00");
  await entry(fb, "refund", "2000", "USD", "2026-03-04 11:00");
  await entry(fb, "payment", "-1111", "USD", "2026-03-04 23:30"); // still 03-04 locally
  const fd = await folio(D, "USD");
  await entry(fd, "charge", "5000", "USD", "2026-03-01 19:00");
  const fc = await folio(C, "CRC");
  await entry(fc, "payment", "-1000000", "CRC", "2026-03-03 10:00");
  const rf = await entry(fc, "refund", "100000", "CRC", "2026-03-04 10:00");
  await entry(fc, "reversal", "-100000", "CRC", "2026-03-04 12:00", rf);
  // C has unreconciled imported evidence: its balance is unknown.
  await db.query(
    `insert into public.finance_import_summaries(property_id, reservation_id, currency, source, source_reference,
       source_status, reported_balance_minor, created_by) values($1, $2, 'CRC', 'cloudbeds-ficticio', 'FX-C', 'confirmed', '0', $3)`,
    [VOLCAN, C, OWNER_ID],
  );

  // Readiness for 03-02: 101 dirty (open turnover), 102 clean (record), C1 out of service.
  await db.query(
    `insert into public.room_turnover_needs(property_id, room_id, reservation_id, stay_item_id, needed_from)
     select $1, $2, $3, s.id, '2026-03-01' from public.stay_items s where s.reservation_id = $3 limit 1`,
    [VOLCAN, R.r101, F],
  );
  await db.query(
    `insert into public.room_readiness_records(property_id, room_id, state, effective_from, reason, recorded_by)
     values($1, $2, 'clean', '2026-03-01', 'Limpieza ficticia', $3)`,
    [VOLCAN, R.r102, OWNER_ID],
  );
  await db.query(
    `insert into public.operations_tasks(property_id, kind, room_id, title, due_date, status, created_by) values
       ($1, 'cleaning', $2, 'Limpieza 101', '2026-03-01', 'open', $4),
       ($1, 'cleaning', $3, 'Limpieza 102', '2026-03-02', 'in_progress', $4),
       ($1, 'maintenance', $5, 'Revisar ducha C1', null, 'in_progress', $4),
       ($1, 'cleaning', $3, 'Limpieza ya hecha', '2026-02-20', 'done', $4)`,
    [VOLCAN, R.r101, R.r102, OWNER_ID, R.c1],
  );
});

afterAll(async () => {
  await db.query(`delete from public.membership_grants where permission = 'reports.owner'`);
  await resetFixture();
  await db.end();
});

describe("owner report on the real database", () => {
  it("matches hand-computed occupancy, revenue, ADR and RevPAR per currency", async () => {
    const result = await createReportingService(owner.client, owner.actor).getMetricReport(QUERY);
    expect(result.status, JSON.stringify(result)).toBe("ok");
    if (result.status !== "ok") return;
    const r = result.data;
    // Available: 6 rooms × 4 nights − blocked (C2 on 03-01, C1 on 03-02 and 03-03) = 24 − 3 = 21.
    expect(r.nightly.map((x) => x.available)).toEqual([5, 5, 5, 6]);
    expect(r.occupancy).toEqual({
      activeRooms: 6,
      blockedRoomNights: 3,
      availableRoomNights: 21,
      soldRoomNights: 10, // A 2, B 3+2, C 2, F 1
      occupancyBasisPoints: 4762, // 10/21 = 47.619 %
    });
    expect(r.revenue).toEqual([
      // 5100000/2 = 2550000; 5100000/21 = 242857.14 → 242857
      {
        currency: "CRC",
        roomRevenueMinor: "5100000",
        pricedRoomNights: 2,
        adrMinor: "2550000",
        revparMinor: "242857",
      },
      // 77000/7 = 11000; 77000/21 = 3666.67 → 3667
      {
        currency: "USD",
        roomRevenueMinor: "77000",
        pricedRoomNights: 7,
        adrMinor: "11000",
        revparMinor: "3667",
      },
    ]);
    expect(r.unpricedRoomNights).toBe(1);
    expect(r.pendingRoomNights).toBe(1);
  });

  it("matches cancellations, sources, cash and balances", async () => {
    const result = await createReportingService(owner.client, owner.actor).getMetricReport(QUERY);
    if (result.status !== "ok") throw new Error(JSON.stringify(result));
    const r = result.data;
    expect(r.cancellations).toMatchObject({
      cancelled: 2,
      noShow: 1,
      sameDay: 1,
      holdExpired: 1,
      lostRoomNights: 4,
    });
    expect(r.cancellations.rows.map((x) => [x.code, x.cancelledOn, x.sameDay])).toEqual([
      ["FX-D", "2026-03-01", true],
      ["FX-E", null, false],
      ["FX-H", "2026-03-02", false],
    ]);
    const by = Object.fromEntries(r.sources.map((s) => [s.source, s]));
    expect(by.booking_com).toMatchObject({
      reservations: 1,
      roomNights: 5,
      revenue: [{ currency: "USD", amountMinor: "57000" }],
    });
    expect(by.direct).toMatchObject({ reservations: 1, roomNights: 2, cancelled: 1 });
    expect(r.cash).toEqual([
      {
        currency: "CRC",
        chargesMinor: "0",
        taxesMinor: "0",
        adjustmentsMinor: "0",
        paymentsReceivedMinor: "1000000",
        paymentReversalsMinor: "0",
        refundsMinor: "100000",
        refundReversalsMinor: "100000",
        netReceiptsMinor: "1000000",
        cancelledNoShowChargesMinor: "0",
      },
      {
        // payments 40000 + 30000 + 25000 + 1111 = 96111; net 96111 − 30000 − 2000 = 64111
        currency: "USD",
        chargesMinor: "45000",
        taxesMinor: "1300",
        adjustmentsMinor: "0",
        paymentsReceivedMinor: "96111",
        paymentReversalsMinor: "30000",
        refundsMinor: "2000",
        refundReversalsMinor: "0",
        netReceiptsMinor: "64111",
        cancelledNoShowChargesMinor: "5000",
      },
    ]);
    // All-time balances: A 40000+1300−40000−99999 = −98699; B −30000+30000−25000+2000−1111 = −24111;
    // D 5000. Total USD −117810 over 3 reservations. C unreconciled; E,F,G,H have no folio.
    expect(r.balances.byCurrency).toEqual([
      { currency: "USD", balanceMinor: "-117810", reservations: 3 },
    ]);
    expect(r.balances.unknown).toEqual([
      { code: "FX-C", reason: "unreconciled" },
      { code: "FX-E", reason: "no_folio" },
      { code: "FX-F", reason: "no_folio" },
      { code: "FX-G", reason: "no_folio" },
      { code: "FX-H", reason: "no_folio" },
    ]);
  });

  it("summarizes the operational date with readiness and open tasks", async () => {
    const result = await createReportingService(owner.client, owner.actor).getOperationalSummary(
      d("2026-03-02"),
    );
    if (result.status !== "ok") throw new Error(JSON.stringify(result));
    const op = result.data;
    expect(op.arrivals.items).toEqual([{ code: "FX-B", status: "in_house", rooms: ["102"] }]);
    expect(op.departures.items).toEqual([{ code: "FX-F", status: "checked_out", rooms: ["102"] }]);
    expect(op.inHouse.items.map((i) => [i.code, i.rooms])).toEqual([
      ["FX-A", ["101"]],
      ["FX-B", ["102"]],
    ]);
    expect(op.housekeeping.counts).toEqual({ clean: 1, dirty: 1, unknown: 3, out_of_service: 1 });
    expect(op.openTasks).toEqual({ cleaning: 2, maintenance: 1, overdue: 1 });
  });

  it("exports CSV from the same calculation", async () => {
    const result = await createReportingService(owner.client, owner.actor).exportReport(
      "metricas",
      QUERY,
    );
    if (result.status !== "ok") throw new Error(JSON.stringify(result));
    expect(result.data.filename).toBe(
      "reporte-metricas-demo-volcan-local-posadaos-2026-03-01-a-2026-03-04.csv",
    );
    const lines = result.data.body.split("\r\n");
    expect(lines).toContain(
      "ocupacion,ocupacion,,47.62,,porcentaje,registros_locales_sin_espejo_cloudbeds,posadaos",
    );
    expect(lines).toContain(
      "ingresos,revpar,USD,36.67,3667,moneda,registros_locales_sin_espejo_cloudbeds,posadaos",
    );
    expect(lines).toContain(
      "caja,caja_neta,USD,641.11,64111,moneda,registros_locales_sin_espejo_cloudbeds,posadaos",
    );
    expect(lines).toContain(
      "saldos,saldo_conocido,USD,-1178.10,-117810,moneda,registros_locales_sin_espejo_cloudbeds,posadaos",
    );
    expect(lines).toContain(
      "saldos,reservas_saldo_desconocido,,5,,reservas,registros_locales_sin_espejo_cloudbeds,posadaos",
    );
  });
});

describe("report permissions", () => {
  it("denies reception without the report permission, in the service and directly in SQL", async () => {
    const result = await createReportingService(reception.client, reception.actor).getMetricReport(
      QUERY,
    );
    expect(result.status).toBe("denied");
    const direct = await reception.client.rpc("read_report_facts", {
      p_property_id: VOLCAN,
      p_from: QUERY.from,
      p_to: QUERY.to,
      p_on: QUERY.on,
    });
    expect(direct.error?.code).toBe("PT403");
  });

  it("denies another property's staff", async () => {
    const direct = await otherReception.client.rpc("read_report_facts", {
      p_property_id: VOLCAN,
      p_from: QUERY.from,
      p_to: QUERY.to,
      p_on: QUERY.on,
    });
    expect(direct.error?.code).toBe("PT403");
  });

  it("allows reception only after an explicit reports.owner grant", async () => {
    await db.query(
      `insert into public.membership_grants(membership_id, permission, granted_by)
       select id, 'reports.owner', $2 from public.memberships where user_id = $1`,
      [RECEPTION_ID, OWNER_ID],
    );
    const granted = await signedIn(USERS.reception);
    const result = await createReportingService(granted.client, granted.actor).getMetricReport(
      QUERY,
    );
    expect(result.status).toBe("ok");
    await db.query(`delete from public.membership_grants where permission = 'reports.owner'`);
  });

  it("rejects an invalid or oversized range in SQL", async () => {
    const tooLong = await owner.client.rpc("read_report_facts", {
      p_property_id: VOLCAN,
      p_from: "2026-01-01",
      p_to: "2027-01-03",
      p_on: "2026-01-01",
    });
    expect(tooLong.error?.code).toBe("PT422");
    const reversed = await createReportingService(owner.client, owner.actor).getMetricReport({
      from: d("2026-03-05"),
      to: d("2026-03-01"),
      on: d("2026-03-02"),
    });
    expect(reversed.status).toBe("validation");
  });
});
