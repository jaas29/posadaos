// Assistant service: the public `suggest`/`answer` operations (ARCHITECTURE §6).
//
// Flow for every suggestion: recheck the actor's permission -> read authorized data through
// other modules' public read operations -> build grounding facts -> call the provider with
// read-only tools -> validate the structured output -> run deterministic grounding checks ->
// append one audit row -> return a suggestion for staff to review.
//
// The service writes assistant-only quota reservations before inference and completes their
// audit afterwards. Pending/failed attempts stay counted; business data remains read-only.
import type { Actor, Permission } from "@/contracts/access";
import { localToday, type LocalDate } from "@/contracts/dates";
import type { OperationResult } from "@/contracts/result";
import { authorize } from "@/modules/access";
import { financeFacts, guestFacts, reservationFacts, stayFacts } from "./grounding";
import { DEFAULT_DAILY_LIMIT, hotelFactsToGrounding, type AssistantSettings } from "./hotel-facts";
import { detectLanguage } from "./language";
import type { AssistantReadPorts, AssistantStore, AuditEntry } from "./ports";
import { estimateCostMicroUsd, formatMicroUsd } from "./pricing";
import { answerPrompt, replyPrompt, summaryPrompt, systemPrompt } from "./prompts";
import type { AiGenerateResult, AiProvider, GroundingSnapshot } from "./provider";
import {
  answerOutputSchema,
  MAX_QUESTION_LENGTH,
  MAX_SUGGESTION_LENGTH,
  replyOutputSchema,
  summaryOutputSchema,
} from "./schemas";
import { executeTool, toolSpecs } from "./tools";
import {
  FAILURE_MESSAGES,
  type AssistantKind,
  type AssistantResult,
  type GroundingFact,
  type Language,
  type ReplySuggestion,
  type StaffAnswer,
  type StaySummarySuggestion,
  type SuggestionMeta,
} from "./types";
import { checkGrounding } from "./verify";

export const NOT_CONFIGURED_MESSAGE =
  "Asistente no configurado: esta instalación no tiene un proveedor de IA (falta ANTHROPIC_API_KEY en el servidor). Redacte manualmente; el resto de la aplicación funciona igual.";

const PERMISSIONS: Record<AssistantKind, Permission[]> = {
  reply_draft: ["messages.view", "messages.send"],
  stay_summary: ["reservations.view"],
  staff_answer: ["reservations.view"],
};

const DENIED: Record<AssistantKind, string> = {
  reply_draft:
    "Su rol no puede redactar respuestas en este hotel, así que no puede pedir sugerencias.",
  stay_summary: "Su rol no puede consultar reservas de este hotel.",
  staff_answer: "Su rol no puede consultar los datos del hotel con el asistente.",
};

export interface AssistantDeps {
  actor: Actor;
  ports: AssistantReadPorts;
  store: AssistantStore;
  /** null when no provider is configured: every operation returns `unavailable`. */
  provider: AiProvider | null;
  unavailableMessage?: string;
  now?: () => Date;
}

function readFailure(
  result: Exclude<OperationResult<unknown>, { status: "ok" }>,
): AssistantResult<never> {
  if (result.status === "denied")
    return { status: "denied", code: "permission_denied", message: result.message };
  if (result.status === "not_found")
    return { status: "not_found", code: result.code, message: result.message };
  return { status: "failed", code: "read_failed", message: FAILURE_MESSAGES.read_failed };
}

async function sha256(text: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const OUTCOME_FOR: Record<
  Exclude<AiGenerateResult<unknown>["status"], "ok">,
  AuditEntry["outcome"]
> = {
  timeout: "timeout",
  rate_limited: "rate_limited",
  refused: "refused",
  truncated: "failed",
  provider_error: "failed",
  invalid_output: "failed",
};

export function createAssistantService(deps: AssistantDeps) {
  const { actor, ports, store, provider } = deps;
  const now = deps.now ?? (() => new Date());
  const today = (): LocalDate => localToday(actor.property.timezone, now());

  function allowed(kind: AssistantKind) {
    return PERMISSIONS[kind].every((p) => authorize(actor, p));
  }

  async function loadSettings(): Promise<OperationResult<AssistantSettings>> {
    const settings = await store.getSettings();
    if (settings.status !== "ok") return settings;
    return {
      status: "ok",
      data: settings.data ?? {
        hotelFacts: [],
        fixtureProvider: false,
        dailyRequestLimit: DEFAULT_DAILY_LIMIT,
      },
    };
  }

  interface RunInput<O> {
    kind: AssistantKind;
    subjectId: string | null;
    settings: AssistantSettings;
    facts: GroundingFact[];
    prompt: string;
    schema: import("zod").ZodType<O>;
    snapshot: Omit<GroundingSnapshot, "task" | "facts" | "today" | "hotelName">;
    text(output: O): string;
    usedIds(output: O): string[];
    unknowns(output: O): string[];
    expectedLanguage?: Language;
    reservationCode?: string;
    maxOutputTokens: number;
  }

  async function run<O>(input: RunInput<O>): Promise<
    AssistantResult<{
      output: O;
      meta: SuggestionMeta;
      proposals: import("./types").AssistantProposal[];
    }>
  > {
    if (!provider) {
      return {
        status: "unavailable",
        code: "not_configured",
        message: deps.unavailableMessage ?? NOT_CONFIGURED_MESSAGE,
      };
    }
    const reserved = await store
      .reserve({
        kind: input.kind,
        subjectId: input.subjectId,
        provider: provider.name,
        model: provider.model,
      })
      .catch(() => ({
        status: "retryable_failure" as const,
        code: "quota_unavailable",
        message: "No se pudo reservar el cupo del asistente.",
        correlationId: crypto.randomUUID(),
      }));
    if (reserved.status !== "ok") return readFailure(reserved);
    if (!reserved.data)
      return {
        status: "unavailable",
        code: "limit_reached",
        message:
          "Se alcanzó el límite de solicitudes del asistente de este hotel en las últimas 24 horas. Cada intento, incluso fallido, consume un cupo; intente más tarde o redacte manualmente.",
      };
    const reservationId = reserved.data;
    const audit = async (entry: Omit<AuditEntry, "kind" | "subjectId" | "provider" | "model">) => {
      const recorded = await store
        .record({
          reservationId,
          kind: input.kind,
          subjectId: input.subjectId,
          provider: provider.name,
          model: provider.model,
          ...entry,
        })
        .catch(() => null);
      if (!recorded || recorded.status !== "ok") {
        console.error("[assistant] audit not recorded", {
          code: recorded?.code ?? "audit_exception",
        });
        return null;
      }
      return recorded.data;
    };
    const toolFacts: GroundingFact[] = [];
    const proposals: import("./types").AssistantProposal[] = [];
    let toolFailure: string | null = null;
    const ctx = { ports, today: today(), permissions: actor.permissions };
    const snapshot: GroundingSnapshot = {
      ...input.snapshot,
      task: input.kind,
      today: ctx.today,
      hotelName: actor.property.name,
      facts: input.facts,
    };
    let generated: AiGenerateResult<O>;
    try {
      generated = await provider.generate({
        task: input.kind,
        system: systemPrompt(input.kind, actor.property.name),
        prompt: input.prompt,
        schema: input.schema,
        tools: toolSpecs(input.kind),
        async executeTool(name, raw) {
          const executed = await executeTool(input.kind, name, raw, ctx);
          if (executed.isError && toolSpecs(input.kind).some((t) => t.name === name))
            toolFailure = executed.content;
          toolFacts.push(...executed.facts);
          proposals.push(...(executed.proposals ?? []));
          return executed;
        },
        maxToolRounds: 3,
        maxOutputTokens: input.maxOutputTokens,
        grounding: snapshot,
      });
    } catch (error) {
      console.error("[assistant] provider threw", { error: String(error).slice(0, 200) });
      generated = {
        status: "provider_error",
        usage: {
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          toolCalls: 0,
          latencyMs: 0,
        },
      };
    }

    const cost = estimateCostMicroUsd(provider.model, generated.usage);
    const usage = {
      input_tokens:
        generated.usage.inputTokens +
        generated.usage.cacheReadTokens +
        generated.usage.cacheWriteTokens,
      output_tokens: generated.usage.outputTokens,
      cost_micro_usd: cost ?? 0,
      latency_ms: generated.usage.latencyMs,
      tool_calls: generated.usage.toolCalls,
    };
    if (generated.status !== "ok") {
      if (generated.detail)
        console.error("[assistant] provider outcome", {
          status: generated.status,
          detail: generated.detail,
        });
      const auditId = await audit({
        outcome: OUTCOME_FOR[generated.status],
        usage,
        referenceIds: [],
        flags: ["provider_error", "timeout"].includes(generated.status)
          ? ["usage_may_be_incomplete"]
          : [],
        suggestionSha256: null,
        suggestionLength: null,
      });
      if (!auditId)
        return { status: "failed", code: "audit_failed", message: FAILURE_MESSAGES.audit_failed };
      const code = generated.status === "invalid_output" ? "invalid_output" : generated.status;
      return { status: "failed", code, message: FAILURE_MESSAGES[code] };
    }

    if (toolFailure) {
      const auditId = await audit({
        outcome: "failed",
        usage,
        referenceIds: [],
        flags: ["read_failed"],
        suggestionSha256: null,
        suggestionLength: null,
      });
      return {
        status: "failed",
        code: auditId ? "read_failed" : "audit_failed",
        message: auditId
          ? `No se puede confirmar la información solicitada: ${toolFailure}`
          : FAILURE_MESSAGES.audit_failed,
      };
    }
    const output = generated.output;
    const text = input.text(output).trim();
    const allFacts = [...input.facts, ...toolFacts];
    const usedIds = input.usedIds(output);
    if (!text || text.length > MAX_SUGGESTION_LENGTH) {
      const auditId = await audit({
        outcome: "failed",
        usage,
        referenceIds: [],
        flags: ["invalid_length"],
        suggestionSha256: null,
        suggestionLength: null,
      });
      if (!auditId)
        return { status: "failed", code: "audit_failed", message: FAILURE_MESSAGES.audit_failed };
      return { status: "failed", code: "invalid_output", message: FAILURE_MESSAGES.invalid_output };
    }
    const flags = checkGrounding({
      text,
      facts: allFacts,
      usedFactIds: usedIds,
      expectedLanguage: input.expectedLanguage,
      reservationCode: input.reservationCode,
    });
    const byId = new Map(allFacts.map((f) => [f.id, f]));
    const references = [...new Set(usedIds)].flatMap((id) => {
      const fact = byId.get(id);
      return fact ? [{ id, label: fact.label }] : [];
    });
    const unknowns = [
      ...new Set([
        ...input.unknowns(output),
        ...references.filter((r) => byId.get(r.id)?.unknown).map((r) => r.label),
      ]),
    ].slice(0, 20);
    const suggestionId = await audit({
      outcome: flags.length ? "flagged" : "suggested",
      usage,
      referenceIds: references.map((r) => r.id).slice(0, 100),
      flags: flags.map((f) => f.code),
      suggestionSha256: await sha256(text),
      suggestionLength: text.length,
    });
    if (!suggestionId)
      return { status: "failed", code: "audit_failed", message: FAILURE_MESSAGES.audit_failed };
    return {
      status: "ok",
      data: {
        output,
        proposals,
        meta: {
          suggestionId,
          provider: provider.name,
          model: provider.model,
          isDemo: provider.name === "fixture",
          language: input.expectedLanguage ?? "es",
          usage: generated.usage,
          estimatedCostUsd: formatMicroUsd(cost),
          references,
          unknowns,
          flags,
        },
      },
    };
  }

  /** Suggests a reply to the latest guest message. Never saves or sends a draft. */
  async function suggestReply(threadId: string): Promise<AssistantResult<ReplySuggestion>> {
    if (!allowed("reply_draft"))
      return { status: "denied", code: "permission_denied", message: DENIED.reply_draft };
    if (!provider)
      return {
        status: "unavailable",
        code: "not_configured",
        message: deps.unavailableMessage ?? NOT_CONFIGURED_MESSAGE,
      };
    const thread = await ports.getThread(threadId);
    if (thread.status !== "ok") return readFailure(thread);
    const inbound = thread.data.messages.filter((m) => m.direction === "inbound" && m.body.trim());
    const latest = inbound.at(-1);
    if (!latest) {
      return {
        status: "validation",
        code: "no_guest_message",
        message: "La conversación no tiene mensajes del huésped que responder.",
      };
    }
    const settings = await loadSettings();
    if (settings.status !== "ok") return readFailure(settings);
    const language = detectLanguage(
      inbound
        .slice(-2)
        .map((m) => m.body)
        .join("\n"),
    );
    const guest = thread.data.guest.state === "linked" ? thread.data.guest : null;
    const facts: GroundingFact[] = [
      ...hotelFactsToGrounding(settings.data.hotelFacts),
      ...guestFacts({ fullName: guest?.fullName ?? null, stay: thread.data.stay }),
    ];
    if (thread.data.stay) {
      const reservation = await ports.getReservation(thread.data.stay.reservationId);
      if (reservation.status === "ok") {
        facts.push(
          ...reservationFacts(reservation.data).filter((f) => !facts.some((x) => x.id === f.id)),
        );
      }
    }
    const result = await run({
      kind: "reply_draft",
      reservationCode: thread.data.stay?.code,
      subjectId: thread.data.id,
      settings: settings.data,
      facts,
      prompt: replyPrompt({
        today: today(),
        language,
        facts,
        messages: thread.data.messages.map((m) => ({
          direction: m.direction,
          body: m.body,
          at: m.providerOccurredAt ?? m.recordedAt,
        })),
      }),
      schema: replyOutputSchema,
      snapshot: {
        language,
        question: latest.body,
        guestFirstName: guest?.fullName.split(/\s+/)[0] ?? null,
      },
      text: (o) => o.reply,
      usedIds: (o) => o.used_fact_ids,
      unknowns: (o) => o.unknowns,
      expectedLanguage: language,
      maxOutputTokens: 4000,
    });
    if (result.status !== "ok") return result;
    return {
      status: "ok",
      data: { text: result.data.output.reply.trim(), meta: result.data.meta },
    };
  }

  async function summarizeReservation(
    reservationId: string,
  ): Promise<AssistantResult<StaySummarySuggestion>> {
    if (!allowed("stay_summary"))
      return { status: "denied", code: "permission_denied", message: DENIED.stay_summary };
    if (!provider)
      return {
        status: "unavailable",
        code: "not_configured",
        message: deps.unavailableMessage ?? NOT_CONFIGURED_MESSAGE,
      };
    const reservation = await ports.getReservation(reservationId);
    if (reservation.status !== "ok") return readFailure(reservation);
    const settings = await loadSettings();
    if (settings.status !== "ok") return readFailure(settings);
    const r = reservation.data;
    const [stay, finance] = await Promise.all([
      ports.getStayStatus(r.id),
      ports.finance ? ports.finance.getReservationFinancialSummary(r.id) : Promise.resolve(null),
    ]);
    const facts = [
      ...reservationFacts(r),
      ...stayFacts(r.code, stay),
      ...financeFacts(r.code, finance),
    ];
    const result = await run({
      kind: "stay_summary",
      reservationCode: r.code,
      subjectId: r.id,
      settings: settings.data,
      facts,
      prompt: summaryPrompt({ today: today(), facts, notes: r.notes }),
      schema: summaryOutputSchema,
      snapshot: { language: "es", question: "", guestFirstName: null },
      text: (o) => [o.summary, ...o.highlights].join("\n"),
      usedIds: (o) => o.used_fact_ids,
      unknowns: (o) => o.unknowns,
      maxOutputTokens: 3000,
    });
    if (result.status !== "ok") return result;
    return {
      status: "ok",
      data: {
        summary: result.data.output.summary.trim(),
        highlights: result.data.output.highlights
          .map((h) => h.trim())
          .filter(Boolean)
          .slice(0, 10),
        meta: result.data.meta,
      },
    };
  }

  async function answer(question: string): Promise<AssistantResult<StaffAnswer>> {
    if (!allowed("staff_answer"))
      return { status: "denied", code: "permission_denied", message: DENIED.staff_answer };
    const text = typeof question === "string" ? question.trim() : "";
    if (text.length < 3 || text.length > MAX_QUESTION_LENGTH) {
      return {
        status: "validation",
        code: "question_invalid",
        message: `Escriba una pregunta de entre 3 y ${MAX_QUESTION_LENGTH} caracteres.`,
      };
    }
    if (!provider)
      return {
        status: "unavailable",
        code: "not_configured",
        message: deps.unavailableMessage ?? NOT_CONFIGURED_MESSAGE,
      };
    const settings = await loadSettings();
    if (settings.status !== "ok") return readFailure(settings);
    const facts = hotelFactsToGrounding(settings.data.hotelFacts);
    const result = await run({
      kind: "staff_answer",
      subjectId: null,
      settings: settings.data,
      facts,
      prompt: answerPrompt({ today: today(), facts, question: text }),
      schema: answerOutputSchema,
      snapshot: { language: "es", question: text, guestFirstName: null },
      text: (o) => o.answer,
      usedIds: (o) => o.used_fact_ids,
      unknowns: (o) => o.unknowns,
      maxOutputTokens: 3000,
    });
    if (result.status !== "ok") return result;
    return {
      status: "ok",
      data: {
        answer: result.data.output.answer.trim(),
        meta: result.data.meta,
        proposals: result.data.meta.flags.length ? [] : result.data.proposals,
      },
    };
  }

  return { suggestReply, summarizeReservation, answer };
}

export type AssistantService = ReturnType<typeof createAssistantService>;
