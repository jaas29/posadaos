// FIXTURE ONLY. In-memory rate store with fictional plans, amounts and charges for unit
// tests and a labeled UI demonstration. It is not hotel policy, is not persisted, and
// must never be selected for a non-fixture property. Changes run synchronously between
// read and write, so the stale-revision/idempotency checks behave like one transaction.
import { addDays, type LocalDate } from "@/contracts/dates";
import { parseCurrency } from "@/contracts/money";
import type { OperationResult } from "@/contracts/result";
import { applyRateChange, emptyNightRule, type RateChangeEvent } from "./change";
import { applyPlanConfiguration, type PlanConfigResult } from "./plan-config";
import type { RateRepository } from "./repository";
import type { NightRule, RatePlan } from "./types";

export const FIXTURE_PLAN_ID = "5a7e0000-0000-4000-8000-000000000001";
export const FIXTURE_PENDING_PLAN_ID = "5a7e0000-0000-4000-8000-000000000002";

export interface FixtureSeed {
  propertyId: string;
  /** Fixture currency, taken from the fixture property; never a real hotel fact. */
  currency: string;
  roomTypes: { id: string; maxOccupancy: number }[];
  from: LocalDate;
  nights: number;
}

interface Store {
  plans: Map<string, RatePlan>;
  /** key: planId|roomTypeId|date */
  nights: Map<string, NightRule>;
  events: RateChangeEvent[];
  configRequests: Map<string, { hash: string; result: PlanConfigResult }>;
}

const key = (planId: string, roomTypeId: string, date: string) => `${planId}|${roomTypeId}|${date}`;

export function fixturePlans(propertyId: string, currency: string): RatePlan[] {
  const code = parseCurrency(currency);
  return [
    {
      id: FIXTURE_PLAN_ID,
      propertyId,
      code: "DEMO",
      name: "Tarifa de demostración (ficticia)",
      currency: code,
      revision: 1,
      chargesStatus: "configured",
      stayLengthBasis: "arrival_night",
      isFixture: true,
      charges: [
        {
          code: "impuesto_demo",
          label: "Impuesto de ejemplo 10 % (ficticio)",
          kind: "tax",
          included: false,
          calculation: { type: "percent_of_room", basisPoints: 1000 },
        },
        {
          code: "limpieza_demo",
          label: "Cargo de ejemplo por estadía (ficticio)",
          kind: "fee",
          included: false,
          calculation: { type: "fixed_per_stay", amountMinor: "1500" },
        },
      ],
    },
    {
      id: FIXTURE_PENDING_PLAN_ID,
      propertyId,
      code: "PEND",
      name: "Plan sin impuestos confirmados (ficticio)",
      currency: code,
      revision: 1,
      chargesStatus: "pending",
      stayLengthBasis: "arrival_night",
      isFixture: true,
      charges: [],
    },
  ];
}

export function createFixtureRateRepository(
  seed: FixtureSeed,
  clock: () => Date = () => new Date(),
): RateRepository {
  const store: Store = {
    plans: new Map(),
    nights: new Map(),
    events: [],
    configRequests: new Map(),
  };
  for (const plan of fixturePlans(seed.propertyId, seed.currency)) store.plans.set(plan.id, plan);
  seed.roomTypes.forEach((type, index) => {
    for (let i = 0; i < seed.nights; i += 1) {
      const date = addDays(seed.from, i);
      for (const planId of [FIXTURE_PLAN_ID, FIXTURE_PENDING_PLAN_ID]) {
        store.nights.set(key(planId, type.id, date), {
          ...emptyNightRule(date, type.id),
          amountMinor: String(8000 + index * 2000),
          includedOccupancy: Math.min(2, type.maxOccupancy),
          extraAdultMinor: "1500",
          extraChildMinor: "500",
          revision: 1,
        });
      }
    }
  });

  const planFor = (propertyId: string, planId: string): OperationResult<RatePlan> => {
    const plan = store.plans.get(planId);
    if (!plan || plan.propertyId !== propertyId) {
      return {
        status: "not_found",
        code: "rate_plan_not_found",
        message: "Plan de tarifas no encontrado.",
      };
    }
    return { status: "ok", data: plan };
  };

  return {
    mode: "fixture",
    async listPlans(propertyId) {
      return {
        status: "ok",
        data: [...store.plans.values()].filter((plan) => plan.propertyId === propertyId),
      };
    },
    async getPlan(propertyId, planId) {
      return planFor(propertyId, planId);
    },
    async loadNights(propertyId, planId, roomTypeId, from, to) {
      const plan = planFor(propertyId, planId);
      if (plan.status !== "ok") return plan;
      const rules: NightRule[] = [];
      for (let date = from; date < to; date = addDays(date, 1)) {
        const rule = store.nights.get(key(planId, roomTypeId, date));
        if (rule) rules.push(rule);
      }
      return { status: "ok", data: rules };
    },
    async applyChange(propertyId, actorId, roomType, input) {
      // No await below: read-check-write is one synchronous critical section.
      const plan = planFor(propertyId, input.ratePlanId);
      if (plan.status !== "ok") return plan;
      const nights: NightRule[] = [];
      for (let date = input.from; date < input.to; date = addDays(date, 1)) {
        const rule = store.nights.get(key(input.ratePlanId, roomType.id, date));
        if (rule) nights.push(rule);
      }
      const outcome = applyRateChange(
        { plan: plan.data, roomType, nights, events: store.events },
        input,
        actorId,
        clock(),
      );
      if (outcome.status !== "ok") return outcome;
      if (outcome.data.kind === "replay") return { status: "ok", data: outcome.data.result };
      store.plans.set(outcome.data.plan.id, outcome.data.plan);
      for (const rule of outcome.data.nights) {
        store.nights.set(key(input.ratePlanId, roomType.id, rule.date), rule);
      }
      store.events.push(outcome.data.event);
      return { status: "ok", data: outcome.data.result };
    },
    async configurePlan(propertyId, _actorId, input) {
      // Synchronous critical section, like applyChange.
      const requestKey = `${propertyId}|${input.idempotencyKey}`;
      const hash = JSON.stringify(input);
      const previous = store.configRequests.get(requestKey);
      if (previous) {
        if (previous.hash !== hash) {
          return {
            status: "conflict",
            code: "idempotency_key_reused",
            message:
              "Esta clave de envío ya se usó para otro cambio. Recargue la página e intente de nuevo.",
          };
        }
        return { status: "ok", data: { ...previous.result, replayed: true } };
      }
      const existing = input.ratePlanId ? store.plans.get(input.ratePlanId) : undefined;
      const scoped = existing && existing.propertyId === propertyId ? existing : undefined;
      const others = [...store.plans.values()].filter((plan) => plan.propertyId === propertyId);
      const outcome = applyPlanConfiguration(
        scoped,
        input,
        propertyId,
        () => crypto.randomUUID(),
        others,
      );
      if (outcome.status !== "ok") return outcome;
      const plan = { ...outcome.data, isFixture: true };
      store.plans.set(plan.id, plan);
      const result: PlanConfigResult = {
        ratePlanId: plan.id,
        revision: plan.revision,
        created: !scoped,
        replayed: false,
      };
      store.configRequests.set(requestKey, { hash, result });
      return { status: "ok", data: result };
    },
    async listChanges(propertyId, planId, limit) {
      const plan = planFor(propertyId, planId);
      if (plan.status !== "ok") return plan;
      return {
        status: "ok",
        data: store.events
          .filter((event) => event.ratePlanId === planId)
          .slice(-limit)
          .reverse(),
      };
    },
  };
}
