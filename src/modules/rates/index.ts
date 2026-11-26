// Rates module public interface: dated rate plans, restrictions and stay quotes.
// Quotes are suggestions only: they never reserve inventory or write reservations.
export * from "./types";
export {
  MAX_QUOTE_NIGHTS,
  evaluateRestrictions,
  quoteStay,
  totalsByCurrency,
  validateCharges,
} from "./quote";
export {
  MAX_CHANGE_NIGHTS,
  applyRateChange,
  emptyNightRule,
  quoteRuleWindow,
  rateChangeHash,
  rateChangeInputSchema,
  ratePatchSchema,
  type RateChangeEvent,
  type RateChangeInput,
  type RateChangeResult,
  type RatePatch,
  type ValidRateChangeInput,
} from "./change";
export { divRoundHalfUp, percentOf } from "./rounding";
export {
  PRICE_SNAPSHOT_VERSION,
  snapshotMatches,
  toPriceSnapshot,
  type AcceptedPriceSnapshot,
} from "./snapshot";
export {
  SCHEMA_PENDING_MESSAGE,
  createUnavailableRateRepository,
  type RateRepository,
  type RateRepositoryMode,
} from "./repository";
export {
  FIXTURE_PENDING_PLAN_ID,
  FIXTURE_PLAN_ID,
  createFixtureRateRepository,
  fixturePlans,
  type FixtureSeed,
} from "./fixture-repository";
export {
  MAX_GRID_NIGHTS,
  createRateService,
  quoteRequestSchema,
  type MultiQuote,
  type RateGrid,
  type RateService,
} from "./service";
export { currencyDigits, decimalToMinor, formatMinor, minorToDecimal } from "./money-format";
export {
  applyPlanConfiguration,
  chargeSchema,
  planConfigInputSchema,
  type PlanConfigInput,
  type PlanConfigResult,
  type ValidPlanConfigInput,
} from "./plan-config";
export {
  createDatabaseRateRepository,
  mapRateError,
  ratesSchemaAvailable,
} from "./database-repository";
