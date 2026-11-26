// Anthropic Messages API adapter (official @anthropic-ai/sdk). Server-side only: the API key
// comes from the server environment and never reaches the browser.
//
// Model settings for Claude Haiku 5.5: adaptive thinking by default (no `thinking` field),
// `output_config.effort: "medium"` (invented room details dropped from 3 of 3 runs to 1 of 3), structured output via `output_config.format`, strict
// read-only tools, no temperature/top_p/top_k and no assistant prefill.
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { AiGenerateRequest, AiGenerateResult, AiProvider } from "./provider";
import { emptyUsage } from "./provider";
import type { UsageSummary } from "./types";

export interface AnthropicProviderOptions {
  apiKey: string;
  model: string;
  /** Per-request timeout in milliseconds (the SDK unit). */
  timeoutMs?: number;
  maxRetries?: number;
  /** Test seam: a custom fetch so unit tests exercise the SDK without any network call. */
  fetch?: typeof fetch;
}

function addUsage(total: UsageSummary, usage: Anthropic.Usage) {
  total.inputTokens += usage.input_tokens;
  total.outputTokens += usage.output_tokens;
  total.cacheReadTokens += usage.cache_read_input_tokens ?? 0;
  total.cacheWriteTokens += usage.cache_creation_input_tokens ?? 0;
}

export function createAnthropicProvider(options: AnthropicProviderOptions): AiProvider {
  const client = new Anthropic({
    apiKey: options.apiKey,
    timeout: options.timeoutMs ?? 30_000,
    maxRetries: options.maxRetries ?? 0,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  });

  async function generate<T>(request: AiGenerateRequest<T>): Promise<AiGenerateResult<T>> {
    const usage = emptyUsage();
    const started = Date.now();
    const finish = <R extends AiGenerateResult<T>>(r: R): R => {
      usage.latencyMs = Date.now() - started;
      return r;
    };
    const tools: Anthropic.Tool[] = request.tools.map((t) => ({
      name: t.name,
      description: t.description,
      input_schema: t.inputSchema as Anthropic.Tool.InputSchema,
      strict: true,
    }));
    const messages: Anthropic.MessageParam[] = [{ role: "user", content: request.prompt }];
    const format = zodOutputFormat(request.schema as never);

    try {
      for (let round = 0; ; round += 1) {
        const lastRound = round >= request.maxToolRounds;
        // create() (not parse()) so stop_reason is inspected before any JSON parsing.
        const response = await client.messages.create({
          model: options.model,
          max_tokens: request.maxOutputTokens,
          // Stable per property and task: cached across requests.
          system: [{ type: "text", text: request.system, cache_control: { type: "ephemeral" } }],
          messages,
          ...(tools.length
            ? {
                tools,
                tool_choice: lastRound ? { type: "none" as const } : { type: "auto" as const },
              }
            : {}),
          output_config: { effort: "medium", format },
        });
        addUsage(usage, response.usage);

        if (response.stop_reason === "refusal") {
          return finish({
            status: "refused",
            usage,
            detail: response.stop_details?.category ?? undefined,
          });
        }
        if (response.stop_reason === "max_tokens") return finish({ status: "truncated", usage });

        if (response.stop_reason === "tool_use" && !lastRound) {
          const calls = response.content.filter(
            (block): block is Anthropic.ToolUseBlock => block.type === "tool_use",
          );
          const results: Anthropic.ToolResultBlockParam[] = [];
          for (const call of calls) {
            usage.toolCalls += 1;
            const executed = await request.executeTool(call.name, call.input);
            results.push({
              type: "tool_result",
              tool_use_id: call.id,
              content: executed.content,
              is_error: executed.isError,
            });
          }
          // Append the assistant turn unchanged (thinking blocks included), then all results.
          messages.push({
            role: "assistant",
            content: response.content as Anthropic.ContentBlockParam[],
          });
          messages.push({ role: "user", content: results });
          continue;
        }

        const text = response.content
          .flatMap((block) => (block.type === "text" ? [block.text] : []))
          .join("");
        let json: unknown;
        try {
          json = JSON.parse(text);
        } catch {
          return finish({ status: "invalid_output", usage });
        }
        const parsed = request.schema.safeParse(json);
        if (!parsed.success) return finish({ status: "invalid_output", usage });
        return finish({ status: "ok", output: parsed.data, usage });
      }
    } catch (error) {
      // Most specific first; APIConnectionTimeoutError extends APIConnectionError extends APIError.
      if (error instanceof Anthropic.APIConnectionTimeoutError)
        return finish({ status: "timeout", usage });
      if (error instanceof Anthropic.RateLimitError)
        return finish({ status: "rate_limited", usage });
      if (error instanceof Anthropic.APIConnectionError) {
        return finish({ status: "provider_error", usage, detail: "connection" });
      }
      if (error instanceof Anthropic.APIError) {
        return finish({ status: "provider_error", usage, detail: `status ${error.status ?? "?"}` });
      }
      return finish({ status: "provider_error", usage, detail: "unexpected" });
    }
  }

  return { name: "anthropic", model: options.model, generate };
}
