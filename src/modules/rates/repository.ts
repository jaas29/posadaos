// Persistence port for rates. Two implementations exist today:
// - fixture: in-memory, fictional, explicitly labeled; never selectable for live data.
// - unavailable: the canonical database schema is missing or unreachable, so every call
//   returns an explicit Spanish pending outcome.
import type { LocalDate } from "@/contracts/dates";
import type { OperationResult } from "@/contracts/result";
import type { RateChangeEvent, RateChangeResult, ValidRateChangeInput } from "./change";
import type { PlanConfigResult, ValidPlanConfigInput } from "./plan-config";
import type { NightRule, RatePlan, RoomTypeCapacity } from "./types";

export type RateRepositoryMode = "fixture" | "database" | "unavailable";

export interface RateRepository {
  readonly mode: RateRepositoryMode;
  /** Database implementations must check current selling authority before producing quotes. */
  checkSelling?(propertyId: string): Promise<OperationResult<null>>;
  listPlans(propertyId: string): Promise<OperationResult<RatePlan[]>>;
  getPlan(propertyId: string, ratePlanId: string): Promise<OperationResult<RatePlan>>;
  /** Rules for local nights in [from, to). Missing nights are simply absent. */
  loadNights(
    propertyId: string,
    ratePlanId: string,
    roomTypeId: string,
    from: LocalDate,
    to: LocalDate,
  ): Promise<OperationResult<NightRule[]>>;
  /**
   * Atomic: stale-revision and idempotency checks, nightly rule upserts, plan revision
   * increment and audit event in one unit. Authorization is rechecked by the store.
   */
  applyChange(
    propertyId: string,
    actorId: string,
    roomType: RoomTypeCapacity,
    input: ValidRateChangeInput,
  ): Promise<OperationResult<RateChangeResult>>;
  /** Atomic create/edit of plan settings and charges (stale-revision, idempotency, audit). */
  configurePlan(
    propertyId: string,
    actorId: string,
    input: ValidPlanConfigInput,
  ): Promise<OperationResult<PlanConfigResult>>;
  listChanges(
    propertyId: string,
    ratePlanId: string,
    limit: number,
  ): Promise<OperationResult<RateChangeEvent[]>>;
}

export const SCHEMA_PENDING_MESSAGE =
  "La gestión de tarifas no está disponible porque falta la migración canónica o la base de datos no responde. No se guardó ni se cotizó nada.";

/** Explicit pending store used when the canonical rates schema is unavailable. */
export function createUnavailableRateRepository(): RateRepository {
  const pending = async () =>
    ({
      status: "provider_pending",
      code: "rates_schema_pending",
      message: SCHEMA_PENDING_MESSAGE,
    }) as const;
  return {
    mode: "unavailable",
    listPlans: pending,
    getPlan: pending,
    loadNights: pending,
    applyChange: pending,
    configurePlan: pending,
    listChanges: pending,
  };
}
