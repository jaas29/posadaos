// Assistant module public interface: read-only, suggestion-only hotel AI (A16).
// Exposes `suggestReply`, `summarizeReservation` and `answer`; there is no write operation.
export * from "./types";
export {
  createAssistantService,
  NOT_CONFIGURED_MESSAGE,
  type AssistantDeps,
  type AssistantService,
} from "./service";
export { createAssistantStore } from "./store";
export { fixtureProviderAllowed, selectProvider, type ProviderSelection } from "./config";
export { createFixtureProvider, FIXTURE_MODEL } from "./fixture-provider";
export type {
  AiProvider,
  AiGenerateRequest,
  AiGenerateResult,
  AiToolSpec,
  ToolExecution,
} from "./provider";
export type { AssistantReadPorts, AssistantStore, AuditEntry } from "./ports";
export { DEFAULT_MODEL, MODEL_PRICES, estimateCostMicroUsd } from "./pricing";
export { detectLanguage } from "./language";
export { checkGrounding, blocksAutoInsert } from "./verify";
export {
  hotelFactSchema,
  parseHotelFacts,
  type AssistantSettings,
  type HotelFact,
} from "./hotel-facts";
export { registeredToolNames, toolSpecs, TOOLS_BY_KIND } from "./tools";
export { escapeUntrusted } from "./prompts";
