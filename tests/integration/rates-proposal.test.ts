// P05 rates integration against canonical local migrations with real Supabase Auth and RLS.
// Uses only the explicitly assigned fictional local database slot.
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addDays, type LocalDate } from "@/contracts/dates";
import {
  createDatabaseRateRepository,
  createRateService,
  quoteRuleWindow,
  quoteStay,
  type PlanConfigInput,
  type RateChangeInput,
  type RateService,
  type StayQuote,
} from "@/modules/rates";
import { createReservationService } from "@/modules/reservations";
import { LAGO, TYPES, USERS, VOLCAN, adminDb, futureNight, newKey, signedIn } from "./helpers";

const db: pg.Pool = adminDb();
let schemaReady = false;

beforeAll(async () => {
  const exists = await db.query("select to_regclass('public.rate_plans') is not null as ok");
  schemaReady = exists.rows[0].ok;
});

afterAll(async () => {
  await db.end();
});

const roomTypes = [
  { id: TYPES.standard, name: "Habitación Estándar", maxOccupancy: 2 },
  { id: TYPES.family, name: "Cabina Familiar", maxOccupancy: 4 },
  { id: TYPES.suite, name: "Suite Vista al Volcán", maxOccupancy: 2 },
];

async function session(email: string) {
  const { client, actor } = await signedIn(email);
  const repository = createDatabaseRateRepository(client, {
    propertyIsFixture: actor.property.isFixture,
  });
  return { client, actor, rates: createRateService({ repository, actor, roomTypes }) };
}

const runCode = () => `T${Math.random().toString(36).slice(2, 8).toUpperCase()}`;

function planInput(overrides: Partial<PlanConfigInput> = {}): PlanConfigInput {
  return {
    idempotencyKey: newKey("plan"),
    reason: "Plan ficticio de prueba",
    code: runCode(),
    name: "Plan de prueba (ficticio)",
    currency: "USD",
    chargesStatus: "configured",
    stayLengthBasis: "arrival_night",
    charges: [
      {
        code: "tax_a",
        label: "Impuesto ficticio",
        kind: "tax",
        included: false,
        calculation: { type: "percent_of_room", basisPoints: 1300 },
      },
      {
        code: "inc_b",
        label: "Incluido ficticio",
        kind: "tax",
        included: true,
        calculation: { type: "percent_of_room", basisPoints: 250 },
      },
      {
        code: "pp",
        label: "Por persona ficticio",
        kind: "fee",
        included: false,
        calculation: { type: "fixed_per_person_night", amountMinor: "75" },
      },
      {
        code: "stay",
        label: "Por estadía ficticio",
        kind: "fee",
        included: false,
        calculation: { type: "fixed_per_stay", amountMinor: "1250" },
      },
    ],
    ...overrides,
  };
}

async function createPlan(rates: RateService, overrides: Partial<PlanConfigInput> = {}) {
  const result = await rates.configurePlan(planInput(overrides));
  if (result.status !== "ok") throw new Error(`plan: ${JSON.stringify(result)}`);
  return result.data;
}

describe.runIf(process.env.POSADA_LOCAL_DB_URL)(
  "P05 canonical rates schema (fictional local database)",
  () => {
    it("canonical schema is present", () => {
      expect(schemaReady).toBe(true);
    });

    it("revalidates and snapshots accepted prices atomically with reservation create/change", async (ctx) => {
      if (!schemaReady) ctx.skip();
      const { client, actor, rates } = await session(USERS.owner);
      const reservations = createReservationService(client, actor);
      const plan = await createPlan(rates);
      const arrival = futureNight(actor, 220 + Math.floor(Math.random() * 300));
      const departure = addDays(arrival, 2);
      const setRates = async (expectedRevision: number, amountMinor: string) => {
        const result = await rates.changeRates({
          ratePlanId: plan.ratePlanId,
          roomTypeId: TYPES.standard,
          from: arrival,
          to: addDays(arrival, 5),
          expectedRevision,
          idempotencyKey: newKey("snapshot-rate"),
          reason: "Tarifa ficticia para aceptar una reserva",
          patch: { amountMinor },
        });
        if (result.status !== "ok") throw new Error(`rate change: ${JSON.stringify(result)}`);
        return result.data.revision;
      };
      const planRevision = await setRates(1, "12000");
      const getQuote = async (start: LocalDate, end: LocalDate) => {
        const result = await rates.quote({
          ratePlanId: plan.ratePlanId,
          roomTypeId: TYPES.standard,
          arrival: start,
          departure: end,
          adults: 2,
          children: 0,
        });
        if (result.status !== "ok" || result.data.outcome !== "quoted") {
          throw new Error(`quote: ${JSON.stringify(result)}`);
        }
        return result.data;
      };
      const staleQuote = await getQuote(arrival, departure);
      await setRates(planRevision, "13000");
      const createInput = (quote: Awaited<ReturnType<typeof getQuote>>, key: string) => ({
        idempotencyKey: key,
        guest: { fullName: "Huésped Ficticio Tarifas" },
        items: [
          {
            roomTypeId: TYPES.standard,
            arrival,
            departure,
            adults: 2,
            children: 0,
            ratePlanId: plan.ratePlanId,
            acceptedTotalMinor: quote.total.amountMinor,
            acceptedRatePlanRevision: quote.ratePlanRevision,
            acceptedPriceAcknowledged: true,
          },
        ],
      });
      const rejected = await reservations.createReservation(
        createInput(staleQuote, newKey("stale-price")),
      );
      expect(rejected).toMatchObject({ status: "conflict", code: "price_changed" });

      const acceptedQuote = await getQuote(arrival, departure);
      const created = await reservations.createReservation(
        createInput(acceptedQuote, newKey("accepted-price")),
      );
      expect(created.status).toBe("ok");
      if (created.status !== "ok") return;
      const initialRows = await db.query(
        `select reservation_revision, rate_plan_id, rate_plan_revision, currency,
                total_minor::text as total_minor, snapshot
           from public.stay_price_snapshots where reservation_id=$1`,
        [created.data.reservationId],
      );
      expect(initialRows.rows).toHaveLength(1);
      expect(initialRows.rows[0]).toMatchObject({
        reservation_revision: 1,
        rate_plan_id: plan.ratePlanId,
        rate_plan_revision: acceptedQuote.ratePlanRevision,
        currency: acceptedQuote.currency,
        total_minor: acceptedQuote.total.amountMinor,
      });

      const detail = await reservations.getReservation(created.data.reservationId);
      expect(detail.status).toBe("ok");
      if (detail.status !== "ok") return;
      const item = detail.data.items[0]!;
      const notesOnly = await reservations.changeReservation!({
        reservationId: detail.data.id,
        expectedRevision: detail.data.revision,
        idempotencyKey: newKey("price-notes"),
        reason: "Nota ficticia sin cambiar el precio aceptado",
        notes: "Solo cambian notas.",
        items: [
          {
            id: item.id,
            roomTypeId: item.roomTypeId,
            arrival: item.arrival,
            departure: item.departure,
            adults: item.adults,
            children: item.children,
          },
        ],
      });
      expect(notesOnly.status).toBe("ok");
      const afterNotes = await db.query(
        "select reservation_revision, snapshot from public.stay_price_snapshots where reservation_id=$1 order by reservation_revision",
        [created.data.reservationId],
      );
      expect(afterNotes.rows).toEqual([
        { reservation_revision: 1, snapshot: initialRows.rows[0].snapshot },
      ]);

      const changedDates = await reservations.getReservation(created.data.reservationId);
      expect(changedDates.status).toBe("ok");
      if (changedDates.status !== "ok") return;
      const current = changedDates.data.items[0]!;
      const extension = addDays(current.departure, 1);
      const unpricedChange = await reservations.changeReservation!({
        reservationId: changedDates.data.id,
        expectedRevision: changedDates.data.revision,
        idempotencyKey: newKey("price-required"),
        reason: "Cambio de fecha ficticio",
        items: [
          {
            id: current.id,
            roomTypeId: current.roomTypeId,
            arrival: current.arrival,
            departure: extension,
            adults: current.adults,
            children: current.children,
          },
        ],
      });
      expect(unpricedChange).toMatchObject({
        status: "validation",
        code: "price_acceptance_required",
      });

      const repricedQuote = await getQuote(current.arrival, extension);
      const repriced = await reservations.changeReservation!({
        reservationId: changedDates.data.id,
        expectedRevision: changedDates.data.revision,
        idempotencyKey: newKey("price-reaccept"),
        reason: "Nueva cotización aceptada para ampliar la estadía",
        items: [
          {
            id: current.id,
            roomTypeId: current.roomTypeId,
            arrival: current.arrival,
            departure: extension,
            adults: current.adults,
            children: current.children,
            ratePlanId: plan.ratePlanId,
            acceptedTotalMinor: repricedQuote.total.amountMinor,
            acceptedRatePlanRevision: repricedQuote.ratePlanRevision,
            acceptedPriceAcknowledged: true,
          },
        ],
      });
      expect(repriced.status).toBe("ok");
      const finalRows = await db.query(
        `select reservation_revision, total_minor::text as total_minor
           from public.stay_price_snapshots where reservation_id=$1 order by reservation_revision`,
        [created.data.reservationId],
      );
      expect(finalRows.rows).toHaveLength(2);
      expect(finalRows.rows[1]).toMatchObject({
        reservation_revision: changedDates.data.revision + 1,
        total_minor: repricedQuote.total.amountMinor,
      });
    });

    it("owner configures a plan and changes dated rates; quotes reflect the change; audit recorded", async (ctx) => {
      if (!schemaReady) ctx.skip();
      const { rates, actor } = await session(USERS.owner);
      const plan = await createPlan(rates);
      expect(plan).toMatchObject({ revision: 1, created: true, replayed: false });

      const from = futureNight(actor, 10);
      const change = (
        expectedRevision: number,
        patch: RateChangeInput["patch"],
        key = newKey("rates"),
      ): RateChangeInput => ({
        ratePlanId: plan.ratePlanId,
        roomTypeId: TYPES.family,
        from,
        to: addDays(from, 5),
        expectedRevision,
        idempotencyKey: key,
        reason: "Temporada ficticia",
        patch,
      });
      const first = await rates.changeRates(
        change(1, { amountMinor: "10000", extraAdultMinor: "1500" }),
      );
      expect(first).toMatchObject({ status: "ok", data: { revision: 2, replayed: false } });
      if (first.status === "ok") expect(first.data.changedNights).toHaveLength(5);

      const quote = await rates.quote({
        ratePlanId: plan.ratePlanId,
        roomTypeId: TYPES.family,
        arrival: from,
        departure: addDays(from, 2),
        adults: 3,
        children: 0,
      });
      expect(quote.status === "ok" && quote.data.outcome).toBe("quoted");

      const second = await rates.changeRates(change(2, { amountMinor: "12000" }));
      expect(second.status).toBe("ok");
      const requoted = await rates.quote({
        ratePlanId: plan.ratePlanId,
        roomTypeId: TYPES.family,
        arrival: from,
        departure: addDays(from, 2),
        adults: 3,
        children: 0,
      });
      if (quote.status !== "ok" || quote.data.outcome !== "quoted") throw new Error("first quote");
      if (requoted.status !== "ok" || requoted.data.outcome !== "quoted")
        throw new Error("requote");
      expect(
        BigInt(requoted.data.roomTotal.amountMinor) - BigInt(quote.data.roomTotal.amountMinor),
      ).toBe(4000n);
      expect(requoted.data.ratePlanRevision).toBe(3);

      const audit = await db.query(
        "select action, details from public.audit_events where record_id = $1 order by id",
        [plan.ratePlanId],
      );
      expect(audit.rows.map((row) => row.action)).toEqual([
        "rates.plan_created",
        "rates.changed",
        "rates.changed",
      ]);
      const history = await rates.listChanges(plan.ratePlanId);
      expect(history.status === "ok" && history.data.map((e) => [e.revision, e.reason])).toEqual([
        [3, "Temporada ficticia"],
        [2, "Temporada ficticia"],
      ]);
    });

    it("stale revision, idempotent replay, key reuse and simultaneous owner edits", async (ctx) => {
      if (!schemaReady) ctx.skip();
      const a = await session(USERS.owner);
      const b = await session(USERS.owner);
      const plan = await createPlan(a.rates);
      const from = futureNight(a.actor, 30);
      const base = (key: string, amount: string): RateChangeInput => ({
        ratePlanId: plan.ratePlanId,
        roomTypeId: TYPES.standard,
        from,
        to: addDays(from, 3),
        expectedRevision: 1,
        idempotencyKey: key,
        reason: "Prueba de concurrencia",
        patch: { amountMinor: amount },
      });
      const [x, y] = await Promise.all([
        a.rates.changeRates(base(newKey("ca"), "9000")),
        b.rates.changeRates(base(newKey("cb"), "9500")),
      ]);
      expect([x.status, y.status].sort()).toEqual(["conflict", "ok"]);
      const loser = x.status === "conflict" ? x : y;
      expect(loser).toMatchObject({ code: "stale_revision", details: { currentRevision: 2 } });

      const key = newKey("replay");
      const ok = await a.rates.changeRates({ ...base(key, "8000"), expectedRevision: 2 });
      const replay = await a.rates.changeRates({ ...base(key, "8000"), expectedRevision: 2 });
      expect(ok).toMatchObject({ status: "ok", data: { revision: 3, replayed: false } });
      expect(replay).toMatchObject({ status: "ok", data: { revision: 3, replayed: true } });
      const reused = await a.rates.changeRates({ ...base(key, "1"), expectedRevision: 3 });
      expect(reused).toMatchObject({ status: "conflict", code: "idempotency_key_reused" });
    });

    it("database validation: min>max stay, occupancy above room type, immutable currency", async (ctx) => {
      if (!schemaReady) ctx.skip();
      const { rates, actor, client } = await session(USERS.owner);
      const plan = await createPlan(rates);
      const from = futureNight(actor, 50);
      // Bypass the TS validation to prove the database enforces the same rules.
      const rpc = (patch: Record<string, unknown>) =>
        (
          client as unknown as {
            rpc: (
              n: string,
              a: unknown,
            ) => Promise<{ error: { code: string; details: string } | null }>;
          }
        ).rpc("change_rates", {
          p_property_id: VOLCAN,
          p_rate_plan_id: plan.ratePlanId,
          p_room_type_id: TYPES.standard,
          p_from: from,
          p_to: addDays(from, 2),
          p_weekdays: [],
          p_expected_revision: 1,
          p_idempotency_key: newKey("dbval"),
          p_reason: "Validación directa",
          p_patch: patch,
        });
      expect((await rpc({ min_stay: 5, max_stay: 2 })).error).toMatchObject({
        code: "PT422",
        details: "min_above_max_stay",
      });
      expect((await rpc({ max_occupancy: 3 })).error).toMatchObject({
        code: "PT422",
        details: "occupancy_above_room_type",
      });
      expect((await rpc({ unknown: 1 })).error).toMatchObject({
        code: "PT422",
        details: "patch_unknown_field",
      });

      const currency = await rates.configurePlan({
        ...planInput({ code: runCode() }),
        ratePlanId: plan.ratePlanId,
        expectedRevision: 1,
        currency: "CRC",
      });
      expect(currency).toMatchObject({ status: "validation", code: "currency_immutable" });
    });

    it("reception cannot change rates or plans, even by calling the RPC directly", async (ctx) => {
      if (!schemaReady) ctx.skip();
      const owner = await session(USERS.owner);
      const plan = await createPlan(owner.rates);
      const reception = await session(USERS.reception);
      const from = futureNight(reception.actor, 60);
      const raw = reception.client as unknown as {
        rpc: (n: string, a: unknown) => Promise<{ error: { code: string } | null }>;
      };
      const direct = await raw.rpc("change_rates", {
        p_property_id: VOLCAN,
        p_rate_plan_id: plan.ratePlanId,
        p_room_type_id: TYPES.standard,
        p_from: from,
        p_to: addDays(from, 1),
        p_weekdays: [],
        p_expected_revision: 1,
        p_idempotency_key: newKey("deny"),
        p_reason: "Intento de recepción",
        p_patch: { amount_minor: 1 },
      });
      expect(direct.error).toMatchObject({ code: "PT403" });
      const config = await raw.rpc("configure_rate_plan", {
        p_property_id: VOLCAN,
        p_rate_plan_id: plan.ratePlanId,
        p_expected_revision: 1,
        p_idempotency_key: newKey("deny"),
        p_reason: "Intento de recepción",
        p_plan: {
          code: "X",
          name: "X",
          currency: "USD",
          charges_status: "configured",
          stay_length_basis: "arrival_night",
          charges: [],
        },
      });
      expect(config.error).toMatchObject({ code: "PT403" });
      // Direct table writes are not granted at all.
      const insert = await (
        reception.client as unknown as {
          from: (t: string) => {
            update: (v: unknown) => {
              eq: (c: string, v: string) => Promise<{ error: { code: string } | null }>;
            };
          };
        }
      )
        .from("rate_plans")
        .update({ revision: 99 })
        .eq("id", plan.ratePlanId);
      expect(insert.error?.code).toBe("42501");
      // Reception can still read and quote (reservations.view).
      expect((await reception.rates.listPlans()).status).toBe("ok");
      const after = await db.query("select revision from public.rate_plans where id = $1", [
        plan.ratePlanId,
      ]);
      expect(after.rows[0].revision).toBe(1);
    });

    it("another property's staff cannot read or change this property's rates", async (ctx) => {
      if (!schemaReady) ctx.skip();
      const owner = await session(USERS.owner);
      const plan = await createPlan(owner.rates);
      const other = await signedIn(USERS.otherReception);
      const raw = other.client as unknown as {
        from: (t: string) => {
          select: (c: string) => {
            eq: (c: string, v: string) => Promise<{ data: unknown[] | null }>;
          };
        };
        rpc: (n: string, a: unknown) => Promise<{ error: { code: string } | null }>;
      };
      const read = await raw.from("rate_plans").select("id").eq("id", plan.ratePlanId);
      expect(read.data).toEqual([]);
      const write = await raw.rpc("change_rates", {
        p_property_id: VOLCAN,
        p_rate_plan_id: plan.ratePlanId,
        p_room_type_id: TYPES.standard,
        p_from: "2030-01-01",
        p_to: "2030-01-02",
        p_weekdays: [],
        p_expected_revision: 1,
        p_idempotency_key: newKey("xprop"),
        p_reason: "Otra propiedad",
        p_patch: { stop_sell: true },
      });
      expect(write.error).toMatchObject({ code: "PT403" });
      expect(other.actor.property.id).toBe(LAGO);
    });

    it("stored price snapshots are immutable and unaffected by later rate edits", async (ctx) => {
      if (!schemaReady) ctx.skip();
      const { rates, actor, service } = await (async () => {
        const s = await session(USERS.owner);
        const signed = await signedIn(USERS.owner);
        return { ...s, service: signed.service };
      })();
      const plan = await createPlan(rates);
      const from = futureNight(actor, 80);
      await rates.changeRates({
        ratePlanId: plan.ratePlanId,
        roomTypeId: TYPES.standard,
        from,
        to: addDays(from, 3),
        expectedRevision: 1,
        idempotencyKey: newKey("snap"),
        reason: "Precio inicial ficticio",
        patch: { amountMinor: "10000" },
      });
      const booking = await service.createReservation({
        idempotencyKey: newKey("snapres"),
        guest: { fullName: "Huésped Ficticio Tarifas" },
        items: [
          {
            roomTypeId: TYPES.standard,
            arrival: from,
            departure: addDays(from, 2),
            adults: 2,
            children: 0,
          },
        ],
      });
      if (booking.status !== "ok") throw new Error(JSON.stringify(booking));
      const item = await db.query(
        "select id, reservation_id from public.stay_items where reservation_id = $1",
        [booking.data.reservationId],
      );
      const sqlQuote = await db.query("select private.quote_stay_item($1,$2,$3,$4,$5,2,0) as q", [
        VOLCAN,
        plan.ratePlanId,
        TYPES.standard,
        from,
        addDays(from, 2),
      ]);
      const q = sqlQuote.rows[0].q;
      expect(q.outcome).toBe("quoted");
      // Simulates the coordinator-owned seam's INSERT (C3 step 5) with the superuser.
      const inserted = await db.query(
        `insert into public.stay_price_snapshots(property_id, reservation_id, stay_item_id, reservation_revision,
         rate_plan_id, rate_plan_revision, currency, total_minor, snapshot, accepted_by)
       values ($1,$2,$3,1,$4,$5,$6,$7,$8,'40000000-0000-4000-8000-000000000001') returning id`,
        [
          VOLCAN,
          item.rows[0].reservation_id,
          item.rows[0].id,
          plan.ratePlanId,
          q.rate_plan_revision,
          q.currency,
          q.total_minor,
          q,
        ],
      );
      await rates.changeRates({
        ratePlanId: plan.ratePlanId,
        roomTypeId: TYPES.standard,
        from,
        to: addDays(from, 3),
        expectedRevision: 2,
        idempotencyKey: newKey("snap2"),
        reason: "Subida ficticia",
        patch: { amountMinor: "15000" },
      });
      const stored = await db.query(
        "select total_minor::text, snapshot from public.stay_price_snapshots where id = $1",
        [inserted.rows[0].id],
      );
      expect(stored.rows[0].total_minor).toBe(q.total_minor);
      await expect(
        db.query("update public.stay_price_snapshots set total_minor = 1 where id = $1", [
          inserted.rows[0].id,
        ]),
      ).rejects.toThrow(/price_snapshot_immutable/);
      await expect(
        db.query("delete from public.stay_price_snapshots where id = $1", [inserted.rows[0].id]),
      ).rejects.toThrow(/price_snapshot_immutable/);
      const fresh = await db.query("select private.quote_stay_item($1,$2,$3,$4,$5,2,0) as q", [
        VOLCAN,
        plan.ratePlanId,
        TYPES.standard,
        from,
        addDays(from, 2),
      ]);
      expect(fresh.rows[0].q.total_minor).not.toBe(q.total_minor);
      expect(fresh.rows[0].q.rate_plan_revision).toBe(3);
    });

    describe("TS engine / SQL authority parity", () => {
      type Case = {
        name: string;
        patches: { offset: number; nights: number; patch: RateChangeInput["patch"] }[];
        arrival: number;
        departure: number;
        adults: number;
        children: number;
        roomType?: string;
        plan?: Partial<PlanConfigInput>;
      };
      const cases: Case[] = [
        {
          name: "priced with extras and all charge kinds",
          patches: [
            {
              offset: 0,
              nights: 4,
              patch: {
                amountMinor: "10001",
                extraAdultMinor: "1500",
                extraChildMinor: "333",
                includedOccupancy: 2,
              },
            },
          ],
          arrival: 0,
          departure: 3,
          adults: 3,
          children: 1,
          roomType: TYPES.family,
        },
        {
          name: "rounding ties",
          patches: [{ offset: 0, nights: 2, patch: { amountMinor: "5" } }],
          arrival: 0,
          departure: 2,
          adults: 1,
          children: 0,
        },
        {
          name: "beyond 2^53",
          patches: [{ offset: 0, nights: 3, patch: { amountMinor: "9007199254740993" } }],
          arrival: 0,
          departure: 3,
          adults: 1,
          children: 0,
        },
        {
          name: "missing middle night",
          patches: [
            { offset: 0, nights: 1, patch: { amountMinor: "100" } },
            { offset: 2, nights: 1, patch: { amountMinor: "100" } },
          ],
          arrival: 0,
          departure: 3,
          adults: 1,
          children: 0,
        },
        {
          name: "min stay on arrival",
          patches: [{ offset: 0, nights: 4, patch: { amountMinor: "100", minStay: 3 } }],
          arrival: 0,
          departure: 2,
          adults: 1,
          children: 0,
        },
        {
          name: "max stay",
          patches: [{ offset: 0, nights: 4, patch: { amountMinor: "100", maxStay: 1 } }],
          arrival: 0,
          departure: 2,
          adults: 1,
          children: 0,
        },
        {
          name: "every-night min stay",
          patches: [
            { offset: 0, nights: 4, patch: { amountMinor: "100" } },
            { offset: 1, nights: 1, patch: { minStay: 4 } },
          ],
          arrival: 0,
          departure: 2,
          adults: 1,
          children: 0,
          plan: { stayLengthBasis: "every_night" },
        },
        {
          name: "stop sell",
          patches: [
            { offset: 0, nights: 4, patch: { amountMinor: "100" } },
            { offset: 1, nights: 1, patch: { stopSell: true } },
          ],
          arrival: 0,
          departure: 3,
          adults: 1,
          children: 0,
        },
        {
          name: "closed to arrival",
          patches: [{ offset: 0, nights: 4, patch: { amountMinor: "100", closedToArrival: true } }],
          arrival: 1,
          departure: 3,
          adults: 1,
          children: 0,
        },
        {
          name: "closed to departure",
          patches: [
            { offset: 0, nights: 4, patch: { amountMinor: "100" } },
            { offset: 2, nights: 1, patch: { closedToDeparture: true } },
          ],
          arrival: 0,
          departure: 2,
          adults: 1,
          children: 0,
        },
        {
          name: "room type occupancy",
          patches: [{ offset: 0, nights: 2, patch: { amountMinor: "100" } }],
          arrival: 0,
          departure: 1,
          adults: 2,
          children: 1,
        },
        {
          name: "rule occupancy",
          patches: [{ offset: 0, nights: 2, patch: { amountMinor: "100", maxOccupancy: 1 } }],
          arrival: 0,
          departure: 1,
          adults: 2,
          children: 0,
        },
        {
          name: "charges pending",
          patches: [{ offset: 0, nights: 2, patch: { amountMinor: "100" } }],
          arrival: 0,
          departure: 2,
          adults: 1,
          children: 0,
          plan: { chargesStatus: "pending", charges: [] },
        },
        {
          name: "included fixed exceeds rate",
          patches: [{ offset: 0, nights: 2, patch: { amountMinor: "100" } }],
          arrival: 0,
          departure: 1,
          adults: 1,
          children: 0,
          plan: {
            charges: [
              {
                code: "fx",
                label: "Fijo incluido",
                kind: "fee",
                included: true,
                calculation: { type: "fixed_per_night", amountMinor: "101" },
              },
            ],
          },
        },
      ];

      function normalizeTs(q: StayQuote) {
        if (q.outcome === "quoted") {
          return {
            outcome: q.outcome,
            total: q.total.amountMinor,
            room: q.roomTotal.amountMinor,
            nights: q.nightly.map((n) => [n.date, n.total.amountMinor]),
          };
        }
        if (q.outcome === "restricted")
          return {
            outcome: q.outcome,
            items: q.violations.map((v) => `${v.code}@${v.date}`).sort(),
          };
        return { outcome: q.outcome, items: q.missing.map((m) => `${m.code}@${m.date}`).sort() };
      }
      function normalizeSql(q: Record<string, unknown>) {
        if (q.outcome === "quoted") {
          return {
            outcome: q.outcome,
            total: q.total_minor,
            room: q.room_total_minor,
            nights: (q.nightly as { date: string; total_minor: string }[]).map((n) => [
              n.date,
              n.total_minor,
            ]),
          };
        }
        const list = (q.violations ?? q.missing) as { code: string; date: string | null }[];
        return { outcome: q.outcome, items: list.map((v) => `${v.code}@${v.date}`).sort() };
      }

      for (const c of cases) {
        it(c.name, async (ctx) => {
          if (!schemaReady) ctx.skip();
          const { rates, actor } = await session(USERS.owner);
          const plan = await createPlan(rates, c.plan);
          const roomTypeId = c.roomType ?? TYPES.standard;
          const start = futureNight(actor, 120 + Math.floor(Math.random() * 400));
          let revision = 1;
          for (const p of c.patches) {
            const result = await rates.changeRates({
              ratePlanId: plan.ratePlanId,
              roomTypeId,
              from: addDays(start, p.offset),
              to: addDays(start, p.offset + p.nights),
              expectedRevision: revision,
              idempotencyKey: newKey("parity"),
              reason: "Paridad ficticia",
              patch: p.patch,
            });
            if (result.status !== "ok") throw new Error(JSON.stringify(result));
            revision = result.data.revision;
          }
          const arrival = addDays(start, c.arrival) as LocalDate;
          const departure = addDays(start, c.departure) as LocalDate;
          const repo = createDatabaseRateRepository((await signedIn(USERS.owner)).client, {
            propertyIsFixture: true,
          });
          const loaded = await repo.getPlan(VOLCAN, plan.ratePlanId);
          const window = quoteRuleWindow(arrival, departure);
          const nights = await repo.loadNights(
            VOLCAN,
            plan.ratePlanId,
            roomTypeId,
            window.from,
            window.to,
          );
          if (loaded.status !== "ok" || nights.status !== "ok") throw new Error("load");
          const roomType = roomTypes.find((t) => t.id === roomTypeId)!;
          const ts = quoteStay(
            loaded.data,
            roomType,
            {
              ratePlanId: plan.ratePlanId,
              roomTypeId,
              arrival,
              departure,
              adults: c.adults,
              children: c.children,
            },
            nights.data,
          );
          const sql = await db.query("select private.quote_stay_item($1,$2,$3,$4,$5,$6,$7) as q", [
            VOLCAN,
            plan.ratePlanId,
            roomTypeId,
            arrival,
            departure,
            c.adults,
            c.children,
          ]);
          expect(normalizeSql(sql.rows[0].q)).toEqual(normalizeTs(ts));
          expect(sql.rows[0].q.rate_plan_revision).toBe(ts.ratePlanRevision);
        });
      }
    });
  },
);
