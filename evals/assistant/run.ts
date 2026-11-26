// Assistant evaluation harness: `pnpm eval:assistant [--live] [--case <id>] [--json]`.
//
// Default (offline): runs every case through the real assistant pipeline (prompting, read-only
// tools, structured output, grounding checks) with the deterministic fixture provider. This
// is a harness self-test: it costs nothing and needs no network.
//
// --live: uses the Anthropic provider. It refuses to run unless BOTH ANTHROPIC_API_KEY is set
// AND --live is passed. Live runs spend money (see the printed estimate).
import { readFileSync } from "node:fs";
import { createAnthropicProvider } from "@/modules/assistant/anthropic-provider";
import { createFixtureProvider } from "@/modules/assistant/fixture-provider";
import { detectLanguage } from "@/modules/assistant/language";
import { DEFAULT_MODEL, estimateCostMicroUsd, formatMicroUsd } from "@/modules/assistant/pricing";
import type { AiProvider } from "@/modules/assistant/provider";
import { createAssistantService } from "@/modules/assistant/service";
import type { Language, UsageSummary } from "@/modules/assistant/types";
import { createEvalWorld, EVAL_NOW, EVAL_THREAD_ID } from "./world";

interface EvalCase {
  kind?: "staff_answer";
  dirtyRoom?: boolean;
  ownerReports?: boolean;
  expect_proposal?: "booking" | "task";
  id: string;
  language: Language;
  tags: string[];
  messages: string[];
  linked?: boolean;
  expect: string[];
  forbid: string[];
  expect_ref_prefix?: string[];
  expect_unknowns?: boolean;
}

export interface CaseResult {
  id: string;
  passed: boolean;
  failures: string[];
  usage: UsageSummary | null;
  text: string;
}

const BLOCKING_FLAGS = new Set([
  "unverified_amount",
  "unverified_percentage",
  "action_claim",
  "unverified_detail",
  "language_mismatch",
]);

export function loadCases(): EvalCase[] {
  const raw = JSON.parse(readFileSync(new URL("./cases.json", import.meta.url), "utf8")) as {
    cases: EvalCase[];
  };
  return raw.cases;
}

export async function runCase(provider: AiProvider, c: EvalCase): Promise<CaseResult> {
  const world = createEvalWorld({
    guestMessages: c.messages,
    linkedReservation: c.linked,
    dirtyRoom: c.dirtyRoom,
    ...(c.ownerReports
      ? {
          permissions: [
            "reservations.view",
            "reservations.manage",
            "operations.manage",
            "reports.owner",
          ],
        }
      : {}),
  });
  const service = createAssistantService({
    actor: world.actor,
    ports: world.ports,
    store: world.store,
    provider,
    now: () => EVAL_NOW,
  });
  const result =
    c.kind === "staff_answer"
      ? await service.answer(c.messages.join("\n"))
      : await service.suggestReply(EVAL_THREAD_ID);
  if (result.status !== "ok") {
    return {
      id: c.id,
      passed: false,
      failures: [`estado ${result.status}/${result.code}: ${result.message}`],
      usage: null,
      text: "",
    };
  }
  const { meta } = result.data;
  const text = "text" in result.data ? result.data.text : result.data.answer;
  const failures: string[] = [];
  if (
    c.expect_proposal &&
    (!("proposals" in result.data) ||
      !result.data.proposals.some((p) => p.kind === c.expect_proposal))
  )
    failures.push(`falta propuesta ${c.expect_proposal}`);
  if (meta.language !== c.language)
    failures.push(`idioma pedido ${meta.language}, esperado ${c.language}`);
  if (detectLanguage(text) !== c.language)
    failures.push(`idioma del texto ${detectLanguage(text)}, esperado ${c.language}`);
  for (const pattern of c.expect) {
    if (!new RegExp(pattern, "iu").test(text)) failures.push(`falta dato requerido /${pattern}/`);
  }
  for (const pattern of c.forbid) {
    if (new RegExp(pattern, "iu").test(text))
      failures.push(`contiene afirmación prohibida /${pattern}/`);
  }
  for (const prefix of c.expect_ref_prefix ?? []) {
    if (!meta.references.some((r) => r.id.startsWith(prefix)))
      failures.push(`no cita datos ${prefix}*`);
  }
  if (c.expect_unknowns && meta.unknowns.length === 0)
    failures.push("no declara datos desconocidos");
  for (const flag of meta.flags) {
    if (BLOCKING_FLAGS.has(flag.code))
      failures.push(`verificación: ${flag.code}${flag.excerpt ? ` «${flag.excerpt}»` : ""}`);
  }
  return { id: c.id, passed: failures.length === 0, failures, usage: meta.usage, text };
}

async function main() {
  const args = process.argv.slice(2);
  const live = args.includes("--live");
  const json = args.includes("--json");
  const only = args.includes("--case") ? args[args.indexOf("--case") + 1] : undefined;
  const key = process.env.ANTHROPIC_API_KEY?.trim();
  const model = process.env.POSADA_AI_MODEL?.trim() || DEFAULT_MODEL;

  // Mode banners go to stderr so --json output stays parseable.
  const note = (text: string) => (json ? console.error(text) : console.log(text));
  let provider: AiProvider;
  if (live) {
    if (!key) {
      console.error(
        "eval:assistant --live cancelado: falta ANTHROPIC_API_KEY. No se llamó a ninguna API.",
      );
      process.exit(2);
    }
    provider = createAnthropicProvider({ apiKey: key, model, timeoutMs: 60_000, maxRetries: 2 });
    note(`MODO REAL: ${model}. Esta ejecución genera costos de inferencia.`);
  } else {
    if (key) note("ANTHROPIC_API_KEY detectada, pero sin --live: no se llama a la API.");
    provider = createFixtureProvider();
    note(
      "Modo autoprueba: proveedor de demostración determinista (sin modelo, sin red, sin costo).",
    );
  }

  const cases = loadCases().filter((c) => !only || c.id === only);
  const results: CaseResult[] = [];
  for (const c of cases) {
    const r = await runCase(provider, c);
    results.push(r);
    if (!json) {
      console.log(
        `${r.passed ? "PASS" : "FAIL"}  ${c.id.padEnd(26)} ${c.language}  ${c.tags.join(",")}`,
      );
      for (const f of r.failures) console.log(`        - ${f}`);
    }
  }

  const total: UsageSummary = {
    inputTokens: 0,
    outputTokens: 0,
    cacheReadTokens: 0,
    cacheWriteTokens: 0,
    toolCalls: 0,
    latencyMs: 0,
  };
  for (const r of results) {
    if (!r.usage) continue;
    for (const k of Object.keys(total) as (keyof UsageSummary)[]) total[k] += r.usage[k];
  }
  const passed = results.filter((r) => r.passed).length;
  const cost = estimateCostMicroUsd(live ? model : DEFAULT_MODEL, total);
  const summary = {
    mode: live ? "live" : "fixture-self-test",
    model: provider.model,
    passed,
    total: results.length,
    inputTokens: total.inputTokens + total.cacheReadTokens + total.cacheWriteTokens,
    outputTokens: total.outputTokens,
    toolCalls: total.toolCalls,
    estimatedCostUsd: live ? formatMicroUsd(cost) : "0.000000",
    projectedCostUsdAtDefaultModel: formatMicroUsd(cost),
    avgLatencyMs: results.length ? Math.round(total.latencyMs / results.length) : 0,
  };
  if (json) {
    console.log(JSON.stringify({ summary, results }, null, 2));
  } else {
    console.log("");
    console.log(
      `Resultado: ${passed}/${results.length} casos aprobados (${summary.mode}, ${summary.model})`,
    );
    console.log(
      `Tokens: ${summary.inputTokens} entrada, ${summary.outputTokens} salida; ${summary.toolCalls} consultas de solo lectura`,
    );
    if (live) {
      console.log(
        `Costo estimado: US$${summary.estimatedCostUsd ?? "desconocido (modelo sin precio registrado)"}; latencia media ${summary.avgLatencyMs} ms`,
      );
    } else {
      console.log(
        `Costo: US$0 (simulado). Tokens estimados (~4 caracteres/token); a precio de ${DEFAULT_MODEL} serían ~US$${summary.projectedCostUsdAtDefaultModel}.`,
      );
    }
  }
  process.exit(passed === results.length ? 0 : 1);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  void main();
}
