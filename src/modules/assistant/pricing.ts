// Estimated inference cost. List prices (USD per million tokens) recorded when the model was
// selected; they are estimates for owner visibility, not an invoice. Unknown models report
// null rather than a guessed price.
import type { UsageSummary } from "./types";

export const DEFAULT_MODEL = "claude-haiku-5-5";

interface ModelPrice {
  inputPerMillion: number;
  outputPerMillion: number;
}

/** Claude Haiku 5.5 list price for prompts up to 100K tokens (our prompts are far smaller). */
export const MODEL_PRICES: Record<string, ModelPrice> = {
  "claude-haiku-5-5": { inputPerMillion: 0.1, outputPerMillion: 0.5 },
};

/** Cost in millionths of a USD (integer, for the audit), or null for an unknown model. */
export function estimateCostMicroUsd(model: string, usage: UsageSummary): number | null {
  const price = MODEL_PRICES[model];
  if (!price) return null;
  // Cache writes bill at 1.25x input, cache reads at 0.1x input.
  const inputEquivalent =
    usage.inputTokens + usage.cacheWriteTokens * 1.25 + usage.cacheReadTokens * 0.1;
  return Math.ceil(
    inputEquivalent * price.inputPerMillion + usage.outputTokens * price.outputPerMillion,
  );
}

export function formatMicroUsd(micro: number | null): string | null {
  if (micro === null) return null;
  return (micro / 1_000_000).toFixed(6);
}
