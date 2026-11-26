// Provider selection from server environment configuration.
//
//   POSADA_AI_PROVIDER  auto (default) | anthropic | off
//   ANTHROPIC_API_KEY   server-side secret; never exposed to the browser
//   POSADA_AI_MODEL     model id (default claude-haiku-5-5)
//   POSADA_AI_TIMEOUT_MS request timeout in ms (default 30000)
//
// auto: the deterministic demonstration provider for a fictional property whose settings
// enable it (local mode only, so a demo never spends); otherwise Anthropic when a key is set;
// otherwise unavailable. anthropic: Anthropic when a key is set, else unavailable. off: never.
import type { Actor } from "@/contracts/access";
import { createAnthropicProvider } from "./anthropic-provider";
import { createFixtureProvider } from "./fixture-provider";
import type { AssistantSettings } from "./hotel-facts";
import { DEFAULT_MODEL } from "./pricing";
import type { AiProvider } from "./provider";
import { NOT_CONFIGURED_MESSAGE } from "./service";

export type ProviderSelection =
  | { state: "ready"; provider: AiProvider; isDemo: boolean }
  | { state: "unavailable"; message: string };

type Env = Record<string, string | undefined>;

export function fixtureProviderAllowed(actor: Actor, settings: AssistantSettings | null, env: Env) {
  return (
    settings?.fixtureProvider === true &&
    actor.property.isFixture &&
    (env.POSADA_ENV_MODE ?? "local") === "local"
  );
}

export function selectProvider(
  actor: Actor,
  settings: AssistantSettings | null,
  env: Env = process.env,
): ProviderSelection {
  const mode = (env.POSADA_AI_PROVIDER ?? "auto").trim().toLowerCase();
  if (mode === "off") {
    return {
      state: "unavailable",
      message: "Asistente desactivado por la configuración del servidor (POSADA_AI_PROVIDER=off).",
    };
  }
  if (mode === "auto" && fixtureProviderAllowed(actor, settings, env)) {
    return { state: "ready", provider: createFixtureProvider(), isDemo: true };
  }
  if ((mode === "auto" || mode === "anthropic") && env.ANTHROPIC_API_KEY?.trim()) {
    const timeout = Number(env.POSADA_AI_TIMEOUT_MS);
    return {
      state: "ready",
      isDemo: false,
      provider: createAnthropicProvider({
        apiKey: env.ANTHROPIC_API_KEY.trim(),
        model: env.POSADA_AI_MODEL?.trim() || DEFAULT_MODEL,
        timeoutMs: Number.isFinite(timeout) && timeout >= 1000 ? timeout : 30_000,
      }),
    };
  }
  return { state: "unavailable", message: NOT_CONFIGURED_MESSAGE };
}
