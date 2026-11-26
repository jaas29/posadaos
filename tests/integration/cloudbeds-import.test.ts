// P16 against the real local database: atomic idempotent apply, quarantine, the
// missing-currency guard, negative balances, cancelled/no-show evidence without inferred
// debt/refunds, reconciliation through the finance module, and owner-only access.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { addDays, localToday } from "@/contracts/dates";
import {
  createImportService,
  getImportFreshness,
  type ImportOptions,
  type PlannedRow,
} from "@/modules/migration";
import {
  standardRows,
  toSourceDate,
  workbookFromRows,
  workbookWithRooms,
  type FixtureRow,
} from "../fixtures/cloudbeds-xlsx";
import {
  adminDb,
  clearReservations,
  committed,
  newKey,
  ROOMS,
  signedIn,
  TYPES,
  USERS,
  VOLCAN,
} from "./helpers";

let db: pg.Pool;
let staging: string;
const NO_CURRENCY: ImportOptions = { currency: null, categoryMap: {} };
const USD: ImportOptions = { currency: "USD", categoryMap: {} };

async function owner() {
  const session = await signedIn(USERS.owner);
  return { ...session, imports: createImportService(session.client, session.actor) };
}

async function stageAndApply(rows: FixtureRow[], options: ImportOptions, key = newKey("import")) {
  const { imports } = await owner();
  const staged = await imports.stage("reservas-ficticias.xlsx", workbookFromRows(rows));
  if (staged.status !== "ok") throw new Error(JSON.stringify(staged));
  const preview = await imports.preview(staged.data.token, options);
  if (preview.status !== "ok") throw new Error(JSON.stringify(preview));
  const applied = await imports.apply(staged.data.token, options, key);
  return { preview: preview.data, applied, token: staged.data.token, key };
}

async function counts() {
  const q = async (sql: string) => Number((await db.query<{ n: string }>(sql)).rows[0]!.n);
  return {
    reservations: await q("select count(*) n from public.reservations"),
    guests: await q("select count(*) n from public.guests"),
    stayItems: await q("select count(*) n from public.stay_items"),
    summaries: await q("select count(*) n from public.finance_import_summaries"),
    entries: await q("select count(*) n from public.financial_entries"),
    links: await q("select count(*) n from public.import_reservation_links"),
    batches: await q("select count(*) n from public.import_batches"),
  };
}

async function summary(sourceId: string) {
  const { rows } = await db.query(
    `select currency, source_status, total_minor, paid_minor, reported_balance_minor, reservation_id
     from public.finance_import_summaries where source_reference = $1`,
    [sourceId],
  );
  return rows[0];
}

let base: string;
let prefix: string;

beforeAll(async () => {
  db = adminDb();
  staging = mkdtempSync(join(tmpdir(), "posada-import-test-"));
  process.env.POSADA_IMPORT_TMPDIR = staging;
});
afterAll(async () => {
  rmSync(staging, { recursive: true, force: true });
  await db.end();
});
beforeEach(async () => {
  await db.query("truncate public.import_batches restart identity cascade");
  await db.query(
    "truncate public.finance_import_reconciliations, public.finance_import_summaries, public.finance_requests cascade",
  );
  await clearReservations(db);
  base = addDays(localToday("America/Costa_Rica"), 600);
  prefix = `T${Math.floor(Math.random() * 1e6)}-`;
});

describe("Cloudbeds import apply", () => {
  it("imports without currency, records no money, and repeat imports are no-ops", async () => {
    const rows = standardRows(base, prefix);
    const first = await stageAndApply(rows, NO_CURRENCY);
    expect(first.applied.status).toBe("ok");
    if (first.applied.status !== "ok") return;
    expect(first.applied.data).toMatchObject({
      rowCount: 10,
      created: 5,
      alreadyImported: 0,
      duplicateInFile: 1,
      quarantined: 4,
      summariesRecorded: 0,
      summariesPendingCurrency: 5,
    });
    // Currency guard: nothing financial at all without a confirmed currency.
    let c = await counts();
    expect(c).toMatchObject({ reservations: 5, guests: 5, summaries: 0, entries: 0, links: 5 });
    // The staged file is removed after a successful apply.
    const { imports } = await owner();
    expect((await imports.preview(first.token, NO_CURRENCY)).status).toBe("not_found");

    // Same file again, now with the confirmed currency: only the evidence is added.
    const second = await stageAndApply(rows, USD);
    if (second.applied.status !== "ok") throw new Error(JSON.stringify(second.applied));
    expect(second.applied.data).toMatchObject({
      created: 0,
      alreadyImported: 5,
      summariesRecorded: 5,
      quarantined: 4,
    });
    c = await counts();
    expect(c).toMatchObject({ reservations: 5, guests: 5, stayItems: 5, summaries: 5, entries: 0 });

    // Third time: a complete no-op (no reservations, guests, evidence or entries).
    const third = await stageAndApply(rows, USD);
    if (third.applied.status !== "ok") throw new Error(JSON.stringify(third.applied));
    expect(third.applied.data).toMatchObject({
      created: 0,
      alreadyImported: 5,
      summariesRecorded: 0,
    });
    const after = await counts();
    expect(after).toEqual({ ...c, batches: c.batches + 1 });
    // Preview of the same file now shows everything as already imported.
    const again = await imports.stage("reservas.xlsx", workbookFromRows(rows));
    if (again.status !== "ok") throw new Error("stage");
    const preview = await imports.preview(again.data.token, USD);
    if (preview.status !== "ok") throw new Error("preview");
    expect(preview.data.plan.counts).toMatchObject({ new: 0, alreadyImported: 5 });

    // Original source ids are preserved on reservation, guest and lineage.
    const { rows: res } = await db.query(
      `select r.source, r.source_reference, r.status, g.source_reference guest_ref
       from public.reservations r join public.guests g on g.id = r.primary_guest_id
       order by r.source_reference`,
    );
    expect(res.map((r) => [r.source_reference, r.status])).toEqual([
      [`${prefix}0001`, "confirmed"],
      [`${prefix}0002`, "confirmed"],
      [`${prefix}0003`, "cancelled"],
      [`${prefix}0004`, "no_show"],
      [`${prefix}0005`, "pending"],
    ]);
    expect(res.every((r) => r.source === "import" && r.guest_ref === r.source_reference)).toBe(
      true,
    );
  });

  it("replays the same apply request instead of creating a second batch", async () => {
    const rows = standardRows(base, prefix);
    const key = newKey("replay");
    const first = await stageAndApply(rows, USD, key);
    if (first.applied.status !== "ok") throw new Error(JSON.stringify(first.applied));
    const before = await counts();
    const { imports } = await owner();
    const replay = await imports.apply(first.token, USD, key);
    expect(replay).toMatchObject({
      status: "ok",
      data: { batchId: first.applied.data.batchId, replayed: true },
    });
    expect(await counts()).toEqual(before);
  });

  it("quarantines rows with reasons and never allocates them", async () => {
    const rows = standardRows(base, prefix);
    const result = await stageAndApply(rows, USD);
    if (result.applied.status !== "ok") throw new Error(JSON.stringify(result.applied));
    const { rows: recorded } = await db.query(
      `select row_number, source_id, outcome, reasons, reservation_id from public.import_rows
       where batch_id = $1 order by row_number`,
      [result.applied.data.batchId],
    );
    const outcome = (id: string) => recorded.filter((r) => r.source_id === `${prefix}${id}`);
    expect(outcome("0006")[0]).toMatchObject({ outcome: "quarantined", reservation_id: null });
    expect(outcome("0006")[0]!.reasons.map((r: { code: string }) => r.code)).toContain(
      "combined_category",
    );
    expect(outcome("0007")[0]!.reasons.map((r: { code: string }) => r.code)).toContain(
      "unknown_category",
    );
    expect(outcome("0008")[0]!.reasons.map((r: { code: string }) => r.code)).toContain(
      "missing_dates",
    );
    expect(outcome("0009")[0]!.reasons.map((r: { code: string }) => r.code)).toContain(
      "nights_mismatch",
    );
    expect(outcome("0001").map((r) => r.outcome)).toEqual(["created", "duplicate_in_file"]);
    // Quarantined categories consumed no inventory: only FX0001 (2 nights) is on standard nights.
    const nights = await committed(db, TYPES.standard, base as never, addDays(base as never, 2));
    expect(Object.values(nights)).toEqual([1, 1]);
    const familyNights = await committed(
      db,
      TYPES.family,
      addDays(base as never, 20),
      addDays(base as never, 22),
    );
    expect(Object.values(familyNights)).toEqual([0, 0]);
  });

  it("preserves negative balances and records cancelled/no-show evidence without inferred money", async () => {
    await stageAndApply(standardRows(base, prefix), USD);
    expect(await summary(`${prefix}0002`)).toMatchObject({
      currency: "USD",
      total_minor: "30000",
      paid_minor: "35000",
      reported_balance_minor: "-5000",
    });
    // Cancelled: total 500, paid 100, reported 0. No debt (400) or refund (-100) inferred.
    expect(await summary(`${prefix}0003`)).toMatchObject({
      source_status: "Cancelado",
      total_minor: "50000",
      paid_minor: "10000",
      reported_balance_minor: "0",
    });
    expect(await summary(`${prefix}0004`)).toMatchObject({
      source_status: "No Show",
      reported_balance_minor: "12000",
    });
    const { rows: cancelled } = await db.query(
      `select count(a.*) n from public.reservations r join public.stay_items s on s.reservation_id = r.id
       left join public.room_assignments a on a.stay_item_id = s.id
       where r.status in ('cancelled','no_show')`,
    );
    expect(Number(cancelled[0].n)).toBe(0);
    expect((await counts()).entries).toBe(0);
    const { rows: folios } = await db.query("select count(*) n from public.folios");
    expect(Number(folios[0].n)).toBe(0);
  });

  it("reconciles one summary through the finance module, keeping the negative opening balance", async () => {
    await stageAndApply(standardRows(base, prefix), USD);
    const { imports } = await owner();
    const candidates = await imports.listReconcileCandidates();
    if (candidates.status !== "ok") throw new Error(JSON.stringify(candidates));
    expect(candidates.data).toHaveLength(5);
    const credit = candidates.data.find((c) => c.sourceReference === `${prefix}0002`)!;
    expect(credit.reservationCode).toMatch(/^R-/);
    expect(credit.guestName).toBe("Tomás Inventado Rojas");

    const reconciled = await imports.finance.reconcileImportSummary({
      summaryId: credit.id,
      confirmedCurrency: "USD",
      openingAmountMinor: "-5000",
      reason: "Saldo a favor según reporte importado",
      idempotencyKey: newKey("reconcile"),
      confirmReportedBalance: true,
    });
    expect(reconciled.status).toBe("ok");
    const { rows: entries } = await db.query(
      "select kind, amount_minor::text amount, source from public.financial_entries",
    );
    expect(entries).toEqual([{ kind: "adjustment", amount: "-5000", source: "import_opening" }]);

    // A cancelled zero balance reconciles with no ledger entry at all.
    const cancelled = candidates.data.find((c) => c.sourceReference === `${prefix}0003`)!;
    const zero = await imports.finance.reconcileImportSummary({
      summaryId: cancelled.id,
      confirmedCurrency: "USD",
      openingAmountMinor: "0",
      reason: "Cancelada sin saldo reportado",
      idempotencyKey: newKey("reconcile"),
      confirmReportedBalance: true,
    });
    expect(zero).toMatchObject({ status: "ok", data: { financialEntryId: null } });
    expect((await counts()).entries).toBe(1);
    const remaining = await imports.listReconcileCandidates();
    expect(remaining.status === "ok" && remaining.data.length).toBe(3);
  });

  it("updates a changed 16-column source row in place (Cloudbeds prevails), no duplicates", async () => {
    const rows = standardRows(base, prefix).slice(0, 2);
    await stageAndApply(rows, USD);
    const before = await counts();
    const changed = rows.map((r, i) =>
      i === 0 ? { ...r, adults: "1", name: "Rebeca Cambiada" } : r,
    );
    const result = await stageAndApply(changed, USD);
    if (result.applied.status !== "ok") throw new Error(JSON.stringify(result.applied));
    expect(result.applied.data).toMatchObject({
      created: 0,
      updated: 1,
      changedSinceImport: 0,
      alreadyImported: 1,
    });
    expect(await counts()).toMatchObject({
      reservations: before.reservations,
      guests: before.guests,
      stayItems: before.stayItems,
    });
    const { rows: guests } = await db.query(
      "select full_name from public.guests order by full_name",
    );
    expect(guests.map((g) => g.full_name)).toContain("Rebeca Cambiada");
  });

  it("imports historical stays without replaying lifecycle effects and quarantines overbooking", async () => {
    const past = addDays(localToday("America/Costa_Rica"), -300);
    const d = (o: number) => toSourceDate(addDays(past, o));
    const historical: FixtureRow = {
      name: "Huésped Histórico Ficticio",
      id: `${prefix}H1`,
      arrival: d(0),
      departure: d(2),
      nights: "2",
      adults: "1",
      children: "0",
      status: "Checked Out",
      category: "Suite Vista al Volcán",
      total: 300,
      paid: 300,
      balance: 0,
    };
    // Suite has one physical unit: a second overlapping confirmed stay cannot fit.
    const f = (o: number) => toSourceDate(addDays(base as never, o));
    const suiteA: FixtureRow = {
      ...historical,
      id: `${prefix}S1`,
      arrival: f(40),
      departure: f(41),
      nights: "1",
      status: "Confirmado",
    };
    const suiteB: FixtureRow = { ...suiteA, id: `${prefix}S2`, name: "Segunda Suite Ficticia" };
    const result = await stageAndApply([historical, suiteA, suiteB], USD);
    if (result.applied.status !== "ok") throw new Error(JSON.stringify(result.applied));
    expect(result.applied.data).toMatchObject({ created: 2, quarantined: 1 });
    const { rows: s2 } = await db.query(
      "select outcome, reasons, financial_outcome from public.import_rows where source_id = $1",
      [`${prefix}S2`],
    );
    expect(s2[0]).toMatchObject({ outcome: "quarantined", financial_outcome: "skipped" });
    expect(s2[0].reasons[0].code).toBe("inventory_unavailable");
    const { rows: events } = await db.query("select count(*) n from public.stay_events");
    expect(Number(events[0].n)).toBe(0);
    const { rows: status } = await db.query(
      "select status from public.reservations where source_reference = $1",
      [`${prefix}H1`],
    );
    expect(status[0].status).toBe("checked_out");
    expect(await summary(`${prefix}S2`)).toBeUndefined();
  });

  it("imports a multi-year history within the API statement limit and checks each row's own nights", async () => {
    // Regression: per-row whole-property reconciliation grew with nights x stays and made a
    // real export exceed the 8 s statement limit. Three standard units, three stays a night.
    const start = addDays(localToday("America/Costa_Rica"), -700);
    const rows: FixtureRow[] = [];
    for (let i = 0; i < 2000; i++) {
      const night = addDays(start, Math.floor(i / 3));
      rows.push({
        name: `Huésped Ficticio ${i}`,
        id: `${prefix}M${i}`,
        arrival: toSourceDate(night),
        departure: toSourceDate(addDays(night, 1)),
        nights: "1",
        adults: "2",
        children: "0",
        status: "Checked Out",
        category: "Habitación Estándar",
        total: 100,
        paid: 100,
        balance: 0,
      });
    }
    // A fourth standard stay on the first night cannot fit and is the only quarantined row.
    rows.push({ ...rows[0]!, id: `${prefix}OVER`, name: "Huésped Sobrevendido Ficticio" });
    const started = Date.now();
    const result = await stageAndApply(rows, USD);
    if (result.applied.status !== "ok") throw new Error(JSON.stringify(result.applied));
    expect(result.applied.data).toMatchObject({ created: 2000, quarantined: 1 });
    expect(Date.now() - started).toBeLessThan(20_000);
    const { rows: over } = await db.query(
      "select outcome, reasons from public.import_rows where source_id = $1",
      [`${prefix}OVER`],
    );
    expect(over[0].outcome).toBe("quarantined");
    expect(over[0].reasons.at(-1).code).toBe("inventory_unavailable");
    const perNight = Object.values(await committed(db, TYPES.standard, start, addDays(start, 667)));
    expect(perNight.slice(0, 666).every((n) => n === 3)).toBe(true);
    expect(perNight[666]).toBe(2);
    const { rows: drift } = await db.query(
      `select count(*) n from public.inventory_nights n
       join private.inventory_counts($1, current_date) c using (room_type_id, night)
       where n.committed <> c.committed`,
      [VOLCAN],
    );
    expect(Number(drift[0].n)).toBe(0);
  }, 60_000);

  describe("physical room column", () => {
    async function applyRooms(rows: FixtureRow[], key = newKey("rooms")) {
      const { imports } = await owner();
      const staged = await imports.stage("reservas-habitaciones.xlsx", workbookWithRooms(rows));
      if (staged.status !== "ok") throw new Error(JSON.stringify(staged));
      const preview = await imports.preview(staged.data.token, USD);
      if (preview.status !== "ok") throw new Error(JSON.stringify(preview));
      const applied = await imports.apply(staged.data.token, USD, key);
      if (applied.status !== "ok") throw new Error(JSON.stringify(applied));
      return { preview: preview.data, applied: applied.data };
    }

    async function placement(sourceId: string) {
      const { rows } = await db.query<{
        room_code: string | null;
        type_code: string;
        adults: number;
        children: number;
        assigned: boolean;
      }>(
        `select x.code room_code, t.code type_code, s.adults, s.children, a.id is not null assigned
         from public.reservations r
         join public.stay_items s on s.reservation_id = r.id
         join public.room_types t on t.id = s.room_type_id
         left join public.room_assignments a on a.stay_item_id = s.id and a.released_at is null
         left join public.rooms x on x.id = a.room_id
         where r.source_reference = $1
         order by t.code, x.code nulls last`,
        [sourceId],
      );
      return rows;
    }

    const OWNER_ID = "40000000-0000-4000-8000-000000000001";
    const f = (o: number) => toSourceDate(addDays(base as never, o));
    const row = (over: Partial<FixtureRow>): FixtureRow => ({
      name: "Huésped Ficticio Habitación",
      id: `${prefix}R`,
      arrival: f(10),
      departure: f(12),
      nights: "2",
      adults: "2",
      children: "0",
      status: "Confirmado",
      category: "Habitación Estándar",
      total: 200,
      paid: 0,
      balance: 200,
      ...over,
    });

    it("assigns physical rooms, splits multi-room stays and resolves combined categories", async () => {
      const rows = [
        row({ id: `${prefix}R1`, rooms: "EST(101)" }),
        row({ id: `${prefix}R2`, adults: "4", rooms: "EST(102), EST 103" }),
        row({
          id: `${prefix}R3`,
          category: "Habitación Estándar, Cabina Familiar (Paquete de Hospedaje y Tour)",
          arrival: f(20),
          departure: f(22),
          adults: "3",
          children: "1",
          rooms: "EST(101), C1",
        }),
        row({ id: `${prefix}R4`, status: "Cancelado", adults: "2", rooms: "S1, C2" }),
        row({ id: `${prefix}R5`, arrival: f(40), departure: f(42), rooms: "N/A" }),
      ];
      const { preview, applied } = await applyRooms(rows);
      expect(preview.extraHeaders).toEqual([]);
      expect(preview.plan.counts.withRooms).toBe(4);
      expect(applied).toMatchObject({ created: 5, quarantined: 0 });

      expect(await placement(`${prefix}R1`)).toEqual([
        { room_code: "101", type_code: "STD", adults: 2, children: 0, assigned: true },
      ]);
      expect(await placement(`${prefix}R2`)).toEqual([
        { room_code: "102", type_code: "STD", adults: 2, children: 0, assigned: true },
        { room_code: "103", type_code: "STD", adults: 2, children: 0, assigned: true },
      ]);
      expect(await placement(`${prefix}R3`)).toEqual([
        { room_code: "C1", type_code: "FAM", adults: 1, children: 1, assigned: true },
        { room_code: "101", type_code: "STD", adults: 2, children: 0, assigned: true },
      ]);
      // Cancelled: rooms kept as stay items, no inventory held.
      expect(await placement(`${prefix}R4`)).toEqual([
        { room_code: null, type_code: "FAM", adults: 1, children: 0, assigned: false },
        { room_code: null, type_code: "SUI", adults: 1, children: 0, assigned: false },
      ]);
      // N/A keeps the type-level allocation of 16-column files.
      expect(await placement(`${prefix}R5`)).toEqual([
        { room_code: null, type_code: "STD", adults: 2, children: 0, assigned: true },
      ]);
      const { rows: notes } = await db.query(
        "select notes from public.reservations where source_reference = $1",
        [`${prefix}R2`],
      );
      expect(notes[0].notes).toContain("Ocupación repartida automáticamente entre 2 habitaciones");
      expect(notes[0].notes).toContain("Habitación de origen: EST(102), EST 103.");
      expect(
        await committed(db, TYPES.standard, addDays(base as never, 10), addDays(base as never, 12)),
      ).toEqual({
        [addDays(base as never, 10)]: 3,
        [addDays(base as never, 11)]: 3,
      });

      // Re-import: nothing new, nothing reassigned.
      const before = await counts();
      const again = await applyRooms(rows);
      expect(again.applied).toMatchObject({ created: 0, alreadyImported: 5 });
      expect(await counts()).toMatchObject({
        reservations: before.reservations,
        stayItems: before.stayItems,
      });
    });

    it("quarantines unknown and physically conflicting rooms without failing the batch", async () => {
      const blockFrom = addDays(base as never, 30);
      // Fictional maintenance block on C1 (blocks are cleared by beforeEach).
      await db.query(
        `insert into public.inventory_blocks (property_id, room_id, arrival, departure, reason, created_by)
         values ($1, $2, $3, $4, 'Mantenimiento ficticio', $5)`,
        [VOLCAN, ROOMS.family1, blockFrom, addDays(blockFrom, 2), OWNER_ID],
      );
      const { applied } = await applyRooms([
        row({ id: `${prefix}U1`, rooms: "EST(999)" }),
        row({ id: `${prefix}O1`, rooms: "EST(101)" }),
        // Same physical room, overlapping nights: type capacity is fine, the room is not.
        row({ id: `${prefix}O2`, arrival: f(11), departure: f(13), rooms: "EST(101)" }),
        row({ id: `${prefix}B1`, arrival: f(30), departure: f(31), nights: "1", rooms: "C1" }),
        row({ id: `${prefix}OK`, arrival: f(11), departure: f(13), rooms: "EST(102)" }),
      ]);
      expect(applied).toMatchObject({ created: 2, quarantined: 3 });
      const { rows } = await db.query<{ source_id: string; outcome: string; code: string }>(
        `select source_id, outcome, reasons->-1->>'code' code from public.import_rows
         where source_id like $1 order by source_id`,
        [`${prefix}%`],
      );
      const byCode = Object.fromEntries(rows.map((r) => [r.source_id, [r.outcome, r.code]]));
      expect(byCode[`${prefix}U1`]).toEqual(["quarantined", "unknown_room"]);
      expect(byCode[`${prefix}O1`]![0]).toBe("created");
      expect(byCode[`${prefix}O2`]).toEqual(["quarantined", "room_unavailable"]);
      expect(byCode[`${prefix}B1`]).toEqual(["quarantined", "room_unavailable"]);
      expect(byCode[`${prefix}OK`]![0]).toBe("created");
      expect(await placement(`${prefix}O2`)).toEqual([]);
    });

    it("keeps 16-column files on type-level allocation with unchanged hashes", async () => {
      const plain = row({ id: `${prefix}P1` });
      const first = await stageAndApply([plain], USD);
      if (first.applied.status !== "ok") throw new Error(JSON.stringify(first.applied));
      expect(first.applied.data).toMatchObject({ created: 1 });
      expect(await placement(`${prefix}P1`)).toEqual([
        { room_code: null, type_code: "STD", adults: 2, children: 0, assigned: true },
      ]);
      const again = await stageAndApply([plain], USD);
      if (again.applied.status !== "ok") throw new Error(JSON.stringify(again.applied));
      expect(again.applied.data).toMatchObject({ created: 0, alreadyImported: 1 });
    });

    describe("updates from a newer export", () => {
      async function latestRow(sourceId: string) {
        const { rows } = await db.query<{
          outcome: string;
          financial_outcome: string;
          reasons: { code: string; message: string }[];
          changes: { field: string; before: unknown; after: unknown }[];
        }>(
          `select outcome, financial_outcome, reasons, changes from public.import_rows
           where source_id = $1 order by created_at desc, row_number desc limit 1`,
          [sourceId],
        );
        return rows[0]!;
      }
      async function reservationOf(sourceId: string) {
        const { rows } = await db.query(
          `select r.id, r.code, r.status, r.revision, r.notes, g.full_name, g.email
           from public.reservations r join public.guests g on g.id = r.primary_guest_id
           where r.source_reference = $1`,
          [sourceId],
        );
        return rows[0]!;
      }
      const fields = (changes: { field: string }[]) => changes.map((c) => c.field).sort();

      it("applies a status change as a historical fact without stay events or money", async () => {
        const original = row({ id: `${prefix}S1`, rooms: "EST(101)" });
        await applyRooms([original]);
        const before = await reservationOf(`${prefix}S1`);
        const { preview, applied } = await applyRooms([
          { ...original, status: "Checked Out", paid: 200, balance: 0 },
        ]);
        expect(preview.plan.counts.updates).toBe(1);
        const planned = preview.plan.rows[0]!;
        expect(planned.outcome).toBe("update");
        expect(planned.diff.map((d) => d.field).sort()).toEqual(["amounts", "status"]);
        expect(applied).toMatchObject({ created: 0, updated: 1, quarantined: 0 });

        const after = await reservationOf(`${prefix}S1`);
        expect(after).toMatchObject({ id: before.id, code: before.code, status: "checked_out" });
        expect(after.revision).toBe(before.revision + 1);
        const row1 = await latestRow(`${prefix}S1`);
        expect(row1.outcome).toBe("updated");
        expect(fields(row1.changes)).toEqual(["amounts", "status"]);
        const { rows: events } = await db.query("select count(*) n from public.stay_events");
        expect(Number(events[0].n)).toBe(0);
        const { rows: ledger } = await db.query("select count(*) n from public.financial_entries");
        expect(Number(ledger[0].n)).toBe(0);
        // Amount evidence: a new version; the previous one is superseded, never altered.
        const { rows: evidence } = await db.query(
          `select source_reference, paid_minor, superseded_by is not null superseded
           from public.finance_import_summaries where reservation_id = $1 order by created_at`,
          [before.id],
        );
        expect(evidence).toEqual([
          { source_reference: `${prefix}S1`, paid_minor: "0", superseded: true },
          { source_reference: `${prefix}S1#v2`, paid_minor: "20000", superseded: false },
        ]);
        await expect(
          db.query(
            "update public.finance_import_summaries set paid_minor = '1' where reservation_id = $1",
            [before.id],
          ),
        ).rejects.toThrow(/financial_history_immutable/);
      });

      it("moves rooms and dates, keeps the reservation, and re-applying the file is a no-op", async () => {
        const original = row({ id: `${prefix}M1`, adults: "4", rooms: "EST(101), EST(102)" });
        await applyRooms([original]);
        const before = await reservationOf(`${prefix}M1`);
        const moved = {
          ...original,
          arrival: f(14),
          departure: f(17),
          nights: "3",
          rooms: "EST(102), EST 103",
        };
        const { applied } = await applyRooms([moved]);
        expect(applied).toMatchObject({ updated: 1, quarantined: 0 });
        expect((await reservationOf(`${prefix}M1`)).id).toBe(before.id);
        expect(await placement(`${prefix}M1`)).toEqual([
          { room_code: "102", type_code: "STD", adults: 2, children: 0, assigned: true },
          { room_code: "103", type_code: "STD", adults: 2, children: 0, assigned: true },
        ]);
        const row1 = await latestRow(`${prefix}M1`);
        expect(fields(row1.changes)).toEqual(["arrival", "departure", "rooms"]);
        // Old nights released, new nights committed (type level and physical).
        expect(
          await committed(
            db,
            TYPES.standard,
            addDays(base as never, 10),
            addDays(base as never, 17),
          ),
        ).toEqual({
          [addDays(base as never, 10)]: 0,
          [addDays(base as never, 11)]: 0,
          [addDays(base as never, 12)]: 0,
          [addDays(base as never, 13)]: 0,
          [addDays(base as never, 14)]: 2,
          [addDays(base as never, 15)]: 2,
          [addDays(base as never, 16)]: 2,
        });
        const same = await applyRooms([moved]);
        expect(same.applied).toMatchObject({ created: 0, updated: 0, alreadyImported: 1 });
        // A swap of rooms between the reservation's own items is not a conflict.
        const swapped = await applyRooms([{ ...moved, rooms: "EST 103, EST(102)" }]);
        expect(swapped.applied).toMatchObject({ updated: 1, quarantined: 0 });
      });

      it("quarantines a room conflict and leaves the reservation exactly as it was", async () => {
        const a = row({ id: `${prefix}C1`, rooms: "EST(101)" });
        const b = row({ id: `${prefix}C2`, rooms: "EST(102)" });
        await applyRooms([a, b]);
        const before = await reservationOf(`${prefix}C2`);
        const placed = await placement(`${prefix}C2`);
        const { applied } = await applyRooms([a, { ...b, rooms: "EST(101)", name: "Otro Nombre" }]);
        expect(applied).toMatchObject({ updated: 0, alreadyImported: 1, quarantined: 1 });
        const row2 = await latestRow(`${prefix}C2`);
        expect(row2.outcome).toBe("quarantined");
        expect(row2.reasons.at(-1)).toMatchObject({ code: "room_unavailable" });
        expect(row2.reasons.at(-1)!.message).toContain("Queda igual que antes");
        expect(await reservationOf(`${prefix}C2`)).toEqual(before);
        expect(await placement(`${prefix}C2`)).toEqual(placed);
      });

      it("applies room changes regardless of file order; only genuine conflicts stay quarantined", async () => {
        // Earlier export: A in 101, B in 102, C in 103, F in S1, G in C1.
        const a = row({ id: `${prefix}A`, rooms: "EST(101)" });
        const b = row({ id: `${prefix}B`, rooms: "EST(102)" });
        const c = row({ id: `${prefix}C`, rooms: "EST(103)" });
        const fRow = row({ id: `${prefix}F`, rooms: "S1", category: "Suite Vista al Volcán" });
        const g = row({ id: `${prefix}G`, rooms: "C1", category: "Cabina Familiar" });
        expect((await applyRooms([a, b, c, fRow, g])).applied).toMatchObject({ created: 5 });

        // Newer export, rows ordered so every room is freed only by a LATER row:
        //  - B moves into 101 before A (later) moves out to 102: a swap.
        //  - D is new and wants S1, freed only by F's cancellation further down.
        //  - H is new and genuinely conflicts with G, which stays in C1. C is unchanged.
        const d = row({ id: `${prefix}D`, rooms: "S1", category: "Suite Vista al Volcán" });
        const h = row({ id: `${prefix}H`, rooms: "C1", category: "Cabina Familiar" });
        const { applied } = await applyRooms([
          { ...b, rooms: "EST(101)" },
          d,
          h,
          { ...a, rooms: "EST(102)" },
          c,
          { ...fRow, status: "Cancelado" },
          g,
        ]);
        expect(applied).toMatchObject({
          created: 1,
          updated: 3,
          alreadyImported: 2,
          quarantined: 1,
          rowCount: 7,
        });
        expect((await placement(`${prefix}A`))[0]!.room_code).toBe("102");
        expect((await placement(`${prefix}B`))[0]!.room_code).toBe("101");
        expect((await placement(`${prefix}D`))[0]!.room_code).toBe("S1");
        expect((await placement(`${prefix}G`))[0]!.room_code).toBe("C1");
        expect(await placement(`${prefix}H`)).toEqual([]);

        // One import_rows record per file row, with its final outcome and no stale reasons.
        const { rows: recorded } = await db.query<{
          source_id: string;
          outcome: string;
          reasons: { code: string }[];
        }>(
          `select source_id, outcome, reasons from public.import_rows
           where batch_id = (select id from public.import_batches order by created_at desc limit 1)
           order by row_number`,
        );
        expect(recorded.map((r) => [r.source_id.slice(prefix.length), r.outcome])).toEqual([
          ["B", "updated"],
          ["D", "created"],
          ["H", "quarantined"],
          ["A", "updated"],
          ["C", "already_imported"],
          ["F", "updated"],
          ["G", "already_imported"],
        ]);
        for (const r of recorded.filter((x) => x.outcome !== "quarantined")) {
          expect(r.reasons).toEqual([]);
        }
        // The swap's change record shows the real previous rooms, not a released placeholder.
        const { rows: swap } = await db.query(
          `select source_id, changes from public.import_rows
           where source_id = any($1) and outcome = 'updated' order by source_id`,
          [[`${prefix}A`, `${prefix}B`]],
        );
        expect(swap.map((r) => r.changes)).toEqual([
          [{ field: "rooms", before: "101", after: "102" }],
          [{ field: "rooms", before: "102", after: "101" }],
        ]);
        expect(recorded.find((r) => r.outcome === "quarantined")!.reasons).toEqual([
          expect.objectContaining({ code: "room_unavailable" }),
        ]);
        const { rows: drift } = await db.query(
          `select count(*) n from public.inventory_nights n
           join private.inventory_counts($1, current_date) c using (room_type_id, night)
           where n.committed <> c.committed`,
          [VOLCAN],
        );
        expect(Number(drift[0].n)).toBe(0);
      });

      it("applies a cancellation with uninterpretable category/rooms and frees its rooms for others", async () => {
        const k = row({ id: `${prefix}K`, adults: "4", rooms: "EST(101), EST(102)" });
        expect((await applyRooms([k])).applied).toMatchObject({ created: 1 });
        const before = await reservationOf(`${prefix}K`);
        // Newer export: two new bookings need 101/102 and come BEFORE the cancellation that frees
        // them; the cancellation itself has N/A rooms and a combined category with 4 guests.
        const n1 = row({ id: `${prefix}N1`, rooms: "EST(101)" });
        const n2 = row({ id: `${prefix}N2`, rooms: "EST(102)" });
        const cancelled = {
          ...k,
          status: "Cancelado",
          rooms: "N/A",
          category: "Habitación Estándar, Cabina Familiar",
        };
        const { preview, applied } = await applyRooms([n1, n2, cancelled]);
        const planned = preview.plan.rows.find((p) => p.row.sourceId === `${prefix}K`)!;
        expect(planned.outcome).toBe("update");
        expect(planned.booking!.statusOnly).toBe(true);
        expect(planned.reasons.map((r) => r.code)).toEqual(["status_only_update"]);
        expect(applied).toMatchObject({ created: 2, updated: 1, quarantined: 0 });

        const after = await reservationOf(`${prefix}K`);
        expect(after).toMatchObject({ id: before.id, status: "cancelled" });
        // Existing stays kept as history, rooms released.
        expect(await placement(`${prefix}K`)).toEqual([
          { room_code: null, type_code: "STD", adults: 2, children: 0, assigned: false },
          { room_code: null, type_code: "STD", adults: 2, children: 0, assigned: false },
        ]);
        expect((await placement(`${prefix}N1`))[0]!.room_code).toBe("101");
        expect((await placement(`${prefix}N2`))[0]!.room_code).toBe("102");
        const recorded = await latestRow(`${prefix}K`);
        expect(recorded.outcome).toBe("updated");
        expect(recorded.reasons.map((r) => r.code)).toEqual(["status_only_update"]);
        expect(recorded.changes.find((c) => c.field === "status")).toMatchObject({
          before: "confirmed",
          after: "cancelled",
        });
        expect(recorded.changes.find((c) => c.field === "source")!.after).toEqual({
          category: "Habitación Estándar, Cabina Familiar",
          rooms: "N/A",
        });
        const { rows: ledger } = await db.query("select count(*) n from public.financial_entries");
        expect(Number(ledger[0].n)).toBe(0);

        // Re-applying the SAME newer file is a no-op, including the status-only cancellation.
        const settled = await reservationOf(`${prefix}K`);
        const again = await applyRooms([n1, n2, cancelled]);
        const replanned = again.preview.plan.rows.find((p) => p.row.sourceId === `${prefix}K`)!;
        expect(replanned.outcome).toBe("already_imported");
        expect(replanned.reasons).toEqual([]);
        expect(again.applied).toMatchObject({
          created: 0,
          updated: 0,
          quarantined: 0,
          alreadyImported: 3,
        });
        const rerecorded = await latestRow(`${prefix}K`);
        expect(rerecorded).toMatchObject({ outcome: "already_imported", reasons: [], changes: [] });
        expect(await reservationOf(`${prefix}K`)).toEqual(settled);
      });

      it("imports cancelled/no-show rows as history when one room type can be determined", async () => {
        const hist = (id: string, category: string, over: Partial<FixtureRow> = {}) =>
          row({ id: `${prefix}${id}`, status: "Cancelado", rooms: "N/A", category, ...over });
        const { applied, preview } = await applyRooms([
          // Package label of one type, more guests than the type holds: history only.
          hist("H1", "Habitación Estándar (Paquete de Hospedaje y Tour)", { adults: "3" }),
          // Combination naming a single type.
          hist("H2", "Habitación Estándar (Paquete de Oferta), Habitación Estándar", {
            status: "No Show",
          }),
          // Two different types: not guessed.
          hist("H3", "Habitación Estándar, Cabina Familiar"),
          // A confirmed package label is still not resolved automatically.
          row({ id: `${prefix}H4`, category: "Habitación Estándar (Paquete de Oferta)" }),
        ]);
        expect(applied).toMatchObject({ created: 2, quarantined: 2 });
        const byId: Record<string, PlannedRow> = Object.fromEntries(
          preview.plan.rows.map((p) => [p.row.sourceId, p]),
        );
        expect(byId[`${prefix}H1`]!.reasons.map((r) => r.code)).toEqual([
          "history_type_inferred",
          "history_occupancy",
        ]);
        expect(byId[`${prefix}H3`]!.reasons.map((r) => r.code)).toEqual(["combined_category"]);
        expect(byId[`${prefix}H4`]!.reasons.map((r) => r.code)).toEqual(["unknown_category"]);
        expect(await placement(`${prefix}H1`)).toEqual([
          { room_code: null, type_code: "STD", adults: 3, children: 0, assigned: false },
        ]);
        expect((await reservationOf(`${prefix}H2`)).status).toBe("no_show");
        expect((await latestRow(`${prefix}H1`)).reasons.map((r) => r.code)).toEqual([
          "history_type_inferred",
          "history_occupancy",
        ]);
        // History holds no inventory.
        expect(
          await committed(
            db,
            TYPES.standard,
            addDays(base as never, 10),
            addDays(base as never, 12),
          ),
        ).toEqual({ [addDays(base as never, 10)]: 0, [addDays(base as never, 11)]: 0 });
      });

      it("resolves the rest of a room cycle when one member genuinely conflicts", async () => {
        const x = row({ id: `${prefix}X`, rooms: "EST(101)" });
        const y = row({ id: `${prefix}Y`, rooms: "EST(102)" });
        const z = row({ id: `${prefix}Z`, rooms: "EST(103)" });
        const w = row({ id: `${prefix}W`, rooms: "C1", category: "Cabina Familiar" });
        expect((await applyRooms([x, y, z, w])).applied).toMatchObject({ created: 4 });
        // Z now also lists C1, which W keeps: Z cannot apply. X and Y swap 101/102 and must apply
        // even though the group attempt including Z fails first.
        const { applied } = await applyRooms([
          { ...z, rooms: "EST(103), C1" },
          { ...x, rooms: "EST(102)" },
          { ...y, rooms: "EST(101)" },
        ]);
        expect(applied).toMatchObject({ updated: 2, quarantined: 1 });
        expect((await placement(`${prefix}X`))[0]!.room_code).toBe("102");
        expect((await placement(`${prefix}Y`))[0]!.room_code).toBe("101");
        expect(await placement(`${prefix}Z`)).toEqual([
          { room_code: "103", type_code: "STD", adults: 2, children: 0, assigned: true },
        ]);
        const zRow = await latestRow(`${prefix}Z`);
        expect(zRow.outcome).toBe("quarantined");
        expect(zRow.reasons).toEqual([expect.objectContaining({ code: "room_unavailable" })]);
      });

      it("names a probable mid-stay room move instead of guessing", async () => {
        const past = addDays(localToday("America/Costa_Rica"), -200);
        const p = (o: number) => toSourceDate(addDays(past, o));
        const stay = { arrival: p(0), departure: p(3), nights: "3", status: "Checked Out" };
        const holder = row({ id: `${prefix}V`, ...stay, rooms: "C1", category: "Cabina Familiar" });
        expect((await applyRooms([holder])).applied).toMatchObject({ created: 1 });
        const { applied } = await applyRooms([
          holder,
          // 2 guests listed in 101 and C1 (C1 held by V): fits in one room -> probable move.
          row({ id: `${prefix}MV`, ...stay, rooms: "EST(101), C1" }),
          // 8 guests in C1 and C2: needs both rooms -> an ordinary room conflict.
          row({
            id: `${prefix}MR`,
            ...stay,
            adults: "8",
            category: "Cabina Familiar",
            rooms: "C1, C2",
          }),
        ]);
        expect(applied).toMatchObject({ quarantined: 2 });
        expect((await latestRow(`${prefix}MV`)).reasons).toEqual([
          {
            code: "possible_room_move",
            message:
              "Varias habitaciones en la misma estadía: puede ser un cambio de habitación; revise manualmente.",
          },
        ]);
        expect((await latestRow(`${prefix}MR`)).reasons.map((r) => r.code)).toEqual([
          "room_unavailable",
        ]);
      });

      it("cancels without a refund and releases the rooms", async () => {
        const original = row({ id: `${prefix}X1`, rooms: "EST(101)", paid: 100, balance: 100 });
        await applyRooms([original]);
        const { applied } = await applyRooms([{ ...original, status: "Cancelado" }]);
        expect(applied).toMatchObject({ updated: 1 });
        expect((await reservationOf(`${prefix}X1`)).status).toBe("cancelled");
        expect(await placement(`${prefix}X1`)).toEqual([
          { room_code: null, type_code: "STD", adults: 2, children: 0, assigned: false },
        ]);
        const { rows: money } = await db.query(
          "select (select count(*) from public.financial_entries) e, (select count(*) from public.folios) f",
        );
        expect(money[0]).toEqual({ e: "0", f: "0" });
        expect(
          await committed(
            db,
            TYPES.standard,
            addDays(base as never, 10),
            addDays(base as never, 12),
          ),
        ).toEqual({ [addDays(base as never, 10)]: 0, [addDays(base as never, 11)]: 0 });
      });

      it("flags local modifications, keeps staff notes and never touches omitted reservations", async () => {
        const kept = row({ id: `${prefix}L1`, rooms: "EST(101)" });
        const omitted = row({ id: `${prefix}L2`, rooms: "EST(102)" });
        await applyRooms([kept, omitted]);
        const imported = await reservationOf(`${prefix}L1`);
        // Staff edit in PosadaOS (notes edit bumps the revision like the normal operation).
        await db.query(
          "update public.reservations set notes = notes || $2, revision = revision + 1 where id = $1",
          [imported.id, "\nNota del personal: llega tarde."],
        );
        const omittedBefore = await reservationOf(`${prefix}L2`);
        const { preview, applied } = await applyRooms([
          { ...kept, adults: "1", email: "nuevo.correo@example.test", source: "Otra fuente" },
        ]);
        expect(preview.plan.rows[0]!.reasons.map((r) => r.code)).toContain("local_modification");
        expect(applied).toMatchObject({ updated: 1 });
        const after = await reservationOf(`${prefix}L1`);
        expect(after.email).toBe("nuevo.correo@example.test");
        expect(after.notes).toContain("Fuente: Otra fuente.");
        expect(after.notes).toContain("Nota del personal: llega tarde.");
        const r1 = await latestRow(`${prefix}L1`);
        expect(r1.reasons.map((r) => r.code)).toContain("local_modification");
        expect(r1.reasons.find((r) => r.code === "local_modification")!.message).toBe(
          "Modificada localmente; Cloudbeds prevalece.",
        );
        expect(fields(r1.changes)).toEqual(["adults", "email"]);
        expect(await reservationOf(`${prefix}L2`)).toEqual(omittedBefore);
      });

      it("flags an amount change after reconciliation without touching the reconciled evidence", async () => {
        const original = row({ id: `${prefix}R9`, rooms: "EST(101)", paid: 0, balance: 200 });
        await applyRooms([original]);
        const { imports } = await owner();
        const candidates = await imports.listReconcileCandidates();
        if (candidates.status !== "ok") throw new Error(JSON.stringify(candidates));
        const summary = candidates.data.find((c) => c.sourceReference === `${prefix}R9`)!;
        const reconciled = await imports.finance.reconcileImportSummary({
          summaryId: summary.id,
          idempotencyKey: newKey("rec"),
          confirmedCurrency: "USD",
          openingAmountMinor: "20000",
          reason: "Conciliación ficticia",
          confirmReportedBalance: true,
        });
        if (reconciled.status !== "ok") throw new Error(JSON.stringify(reconciled));
        const { applied } = await applyRooms([{ ...original, paid: 50, balance: 150 }]);
        expect(applied).toMatchObject({ updated: 1 });
        const r = await latestRow(`${prefix}R9`);
        expect(r.financial_outcome).toBe("changed_after_reconciliation");
        expect(r.reasons.map((x) => x.code)).toContain("amount_changed_after_reconciliation");
        const { rows: evidence } = await db.query(
          "select count(*) n, bool_or(superseded_by is not null) s from public.finance_import_summaries where source_reference like $1",
          [`${prefix}R9%`],
        );
        expect(evidence[0]).toEqual({ n: "1", s: false });
      });

      it("imports a 31-adult group across 8 rooms, checked per room", async () => {
        const typeId = "20000000-0000-4000-8000-0000000000a9";
        await db.query(
          `insert into public.room_types (id, property_id, code, name, max_occupancy, sort_order)
           values ($1, $2, 'GRP', 'Cabina Grupo Ficticia', 4, 90)`,
          [typeId, VOLCAN],
        );
        try {
          for (let i = 1; i <= 8; i++) {
            await db.query(
              `insert into public.rooms (property_id, room_type_id, code, name, sort_order)
               values ($1, $2, $3, $4, $5)`,
              [VOLCAN, typeId, `G${i}`, `Grupo ${i}`, 90 + i],
            );
          }
          const rooms = Array.from({ length: 8 }, (_, i) => `G${i + 1}`).join(", ");
          const group = row({ id: `${prefix}G1`, adults: "31", children: "0", rooms });
          const tooBig = row({
            id: `${prefix}G2`,
            adults: "33",
            arrival: f(50),
            departure: f(52),
            rooms,
          });
          const typeLevel = row({ id: `${prefix}G3`, adults: "21", rooms: "N/A" });
          const { preview, applied } = await applyRooms([group, tooBig, typeLevel]);
          const byId: Record<string, PlannedRow> = Object.fromEntries(
            preview.plan.rows.map((p) => [p.row.sourceId, p]),
          );
          expect(byId[`${prefix}G1`]!.booking!.items.map((i) => i.adults)).toEqual([
            4, 4, 4, 4, 4, 4, 4, 3,
          ]);
          expect(byId[`${prefix}G2`]!.reasons.map((r) => r.code)).toEqual(["occupancy_exceeded"]);
          expect(byId[`${prefix}G3`]!.reasons.map((r) => r.code)).toContain("occupants_invalid");
          expect(applied).toMatchObject({ created: 1, quarantined: 2 });
          expect((await placement(`${prefix}G1`)).length).toBe(8);
        } finally {
          await clearReservations(db);
          await db.query("delete from public.rooms where room_type_id = $1", [typeId]);
          await db.query("delete from public.room_types where id = $1", [typeId]);
        }
      });

      it("records the batch data date and exposes it to reception", async () => {
        const { imports } = await owner();
        const today = localToday("America/Costa_Rica");
        const staged = await imports.stage(
          "reservas-fecha.xlsx",
          workbookWithRooms([
            row({ id: `${prefix}D1`, booked: toSourceDate(addDays(today, -3)), rooms: "EST(101)" }),
          ]),
        );
        if (staged.status !== "ok") throw new Error(JSON.stringify(staged));
        const exportDate = today;
        // An export date older than the newest booking in the file is impossible.
        const tooOld = await imports.apply(
          staged.data.token,
          { ...USD, exportDate: addDays(today, -10) },
          newKey("old"),
        );
        expect(tooOld).toMatchObject({ status: "validation", code: "export_date_invalid" });
        const applied = await imports.apply(
          staged.data.token,
          { ...USD, exportDate },
          newKey("date"),
        );
        if (applied.status !== "ok") throw new Error(JSON.stringify(applied));
        const reception = await signedIn(USERS.reception);
        const freshness = await getImportFreshness(reception.client, VOLCAN);
        expect(freshness).toMatchObject({
          status: "ok",
          data: { asOf: exportDate, confirmed: true },
        });
        const other = await signedIn(USERS.otherReception);
        expect((await getImportFreshness(other.client, VOLCAN)).status).toBe("denied");
      });
    });
  });

  it("leaves no partial batch when the database rejects the apply", async () => {
    const { client } = await owner();
    const before = await counts();
    const good = {
      row_number: 2,
      source_id: `${prefix}OK`,
      row_hash: "a".repeat(64),
      outcome: "ready",
      reasons: [],
      source_data: { name: "Fila Buena" },
      booking: {
        full_name: "Fila Buena Ficticia",
        status: "confirmed",
        room_type_id: TYPES.standard,
        arrival: addDays(base as never, 50),
        departure: addDays(base as never, 51),
        adults: 1,
        children: 0,
        notes: "prueba",
      },
      financial: "none",
      summary: null,
    };
    const bad = { ...good, row_number: 3, source_id: `${prefix}BAD`, outcome: "mystery" };
    const { error } = await client.rpc("import_apply_batch", {
      p_property_id: VOLCAN,
      p_idempotency_key: newKey("atomic"),
      p_batch: {
        file_name: "x.xlsx",
        file_sha256: "b".repeat(64),
        confirmed_currency: null,
        rows: [good, bad],
      },
    });
    expect(error?.details).toBe("row_invalid");
    expect(await counts()).toEqual(before);

    const { error: currencyError } = await client.rpc("import_apply_batch", {
      p_property_id: VOLCAN,
      p_idempotency_key: newKey("atomic"),
      p_batch: {
        file_name: "x.xlsx",
        file_sha256: "b".repeat(64),
        confirmed_currency: "EUR",
        rows: [good],
      },
    });
    expect(currencyError?.details).toBe("currency_not_configured");
    expect(await counts()).toEqual(before);
  });

  it("is owner-only: reception is denied by the module and by the database", async () => {
    const reception = await signedIn(USERS.reception);
    const imports = createImportService(reception.client, reception.actor);
    const staged = await imports.stage("r.xlsx", workbookFromRows(standardRows(base, prefix)));
    expect(staged.status).toBe("denied");
    const { error } = await reception.client.rpc("import_apply_batch", {
      p_property_id: VOLCAN,
      p_idempotency_key: newKey("denied"),
      p_batch: { file_name: "x.xlsx", file_sha256: "b".repeat(64), rows: [] },
    });
    expect(error?.message).toBe("permission_denied");
    const { data } = await reception.client.from("import_batches").select("id");
    expect(data).toEqual([]);
  });
});
