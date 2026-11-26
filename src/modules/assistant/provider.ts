// Thin, replaceable model-provider seam. The provider receives a rendered prompt, an output
// schema and a list of READ-ONLY tools that it can only invoke through `executeTool`, which
// the assistant service controls (unknown tool names are rejected there, never executed).
import type { z } from "zod";
import type { AssistantKind, GroundingFact, Language, UsageSummary } from "./types";

export interface AiToolSpec {
  name: string;
  description: string;
  /** JSON Schema for the tool input (strict: every property required, no extras). */
  inputSchema: Record<string, unknown>;
}

export interface ToolExecution {
  /** Text returned to the model as the tool result. */
  content: string;
  proposals?: import("./types").AssistantProposal[];
  isError: boolean;
  /** Grounding facts produced by the read (also used by the deterministic provider). */
  facts: GroundingFact[];
}

/** Structured view of the same inputs, used only by deterministic (non-model) providers. */
export interface GroundingSnapshot {
  task: AssistantKind;
  language: Language;
  /** Latest guest message (reply) or staff question (answer); untrusted text. */
  question: string;
  today: string;
  hotelName: string;
  guestFirstName: string | null;
  facts: GroundingFact[];
}

export interface AiGenerateRequest<T> {
  task: AssistantKind;
  system: string;
  prompt: string;
  schema: z.ZodType<T>;
  tools: AiToolSpec[];
  executeTool(name: string, input: unknown): Promise<ToolExecution>;
  maxToolRounds: number;
  maxOutputTokens: number;
  grounding: GroundingSnapshot;
}

export type AiGenerateResult<T> =
  | { status: "ok"; output: T; usage: UsageSummary }
  | {
      status:
        "timeout" | "rate_limited" | "refused" | "truncated" | "provider_error" | "invalid_output";
      usage: UsageSummary;
      /** Internal diagnostic (logged server-side only, never shown to guests). */
      detail?: string;
    };

export interface AiProvider {
  readonly name: "anthropic" | "fixture";
  readonly model: string;
  generate<T>(request: AiGenerateRequest<T>): Promise<AiGenerateResult<T>>;
}

export function emptyUsage(): UsageSummary {
  return {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    toolCalls: 0,
    latencyMs: 0,
  };
}
