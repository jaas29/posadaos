"use client";

import Link from "next/link";
import styles from "./assistant.module.css";
import { useActionState, useEffect, useRef, useState, useTransition } from "react";
import type { SuggestionMeta } from "@/modules/assistant/types";
import { Alert } from "@/ui/alert";
import { Badge } from "@/ui/badge";
import { Button } from "@/ui/button";
import { Field, Textarea } from "@/ui/field";
import { askAssistantAction, summarizeReservationAction, suggestReplyAction } from "./actions";
import type { AnswerState, AssistantError, ReplyState, SummaryState } from "./state";

export interface AvailabilityProps {
  state: "ready" | "unavailable";
  isDemo: boolean;
  message: string | null;
}

export function AssistantUnavailable({ message }: { message: string | null }) {
  return (
    <div data-testid="assistant-unavailable">
      <Alert title="Asistente no configurado">
        {message ??
          "El asistente no está disponible en esta instalación. Todas las funciones del hotel siguen disponibles."}
      </Alert>
    </div>
  );
}

function ErrorView({ state }: { state: AssistantError }) {
  return (
    <div data-testid="assistant-error" data-code={state.code} aria-live="polite">
      <Alert tone="error" title={state.title}>
        {state.message}
      </Alert>
    </div>
  );
}

/** Provenance, grounding references, unknowns, warnings and usage of one suggestion. */
export function SuggestionMetaView({ meta }: { meta: SuggestionMeta }) {
  return (
    <div className={styles.meta} data-testid="assistant-meta">
      <p className="flex flex-wrap items-center gap-2">
        {meta.isDemo ? (
          <Badge className="border-amber-300 bg-amber-50 text-amber-900">
            Demostración: texto simulado sin modelo de IA
          </Badge>
        ) : (
          <Badge>Modelo {meta.model}</Badge>
        )}
        <span data-testid="assistant-usage">
          {meta.usage.inputTokens + meta.usage.cacheReadTokens + meta.usage.cacheWriteTokens} tokens
          de entrada · {meta.usage.outputTokens} de salida
          {meta.usage.toolCalls ? ` · ${meta.usage.toolCalls} consulta(s) de solo lectura` : ""}
          {meta.isDemo
            ? " · costo: US$0 (simulado)"
            : meta.estimatedCostUsd
              ? ` · costo estimado US$${meta.estimatedCostUsd}`
              : " · costo desconocido para este modelo"}
        </span>
      </p>
      {meta.flags.length ? (
        <div data-testid="assistant-flags">
          <Alert tone="error" title="Revise antes de usar">
            <ul className="list-disc pl-4">
              {meta.flags.map((f, i) => (
                <li key={i} data-flag={f.code}>
                  {f.message}
                  {f.excerpt ? ` («${f.excerpt}»)` : ""}
                </li>
              ))}
            </ul>
          </Alert>
        </div>
      ) : null}
      {meta.unknowns.length ? (
        <div data-testid="assistant-unknowns">
          <p className="font-medium text-stone-700">Sin confirmar (verifique con el equipo):</p>
          <ul className="list-disc pl-4">
            {meta.unknowns.map((u, i) => (
              <li key={i}>{u}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <p>
        Las comprobaciones automáticas detectan algunos errores; no garantizan la exactitud. Revise
        las fuentes antes de guardar o enviar.
      </p>
      {meta.references.length ? (
        <div data-testid="assistant-references">
          <p className="font-medium text-stone-700">Basado en datos del sistema:</p>
          <ul className="flex flex-wrap gap-1">
            {meta.references.map((r) => (
              <li key={r.id}>
                <Badge>{r.label}</Badge>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

/**
 * "Sugerir respuesta": asks for a reply suggestion and places it in the existing draft editor
 * textarea. It never saves the draft and never sends anything; staff edit and save/send with
 * the normal controls. Suggestions with serious grounding warnings are not inserted silently.
 */
export function SuggestReply({
  threadId,
  availability,
  onInsert,
}: {
  threadId: string;
  availability: AvailabilityProps;
  onInsert(text: string): void;
}) {
  const [state, setState] = useState<ReplyState>({ status: "idle" });
  const [pending, startTransition] = useTransition();
  if (availability.state === "unavailable")
    return <AssistantUnavailable message={availability.message} />;
  const request = () =>
    startTransition(async () => {
      const result = await suggestReplyAction(threadId);
      setState(result);
      if (result.status === "ok" && !result.blocked) onInsert(result.text);
    });
  return (
    <div
      className="space-y-2 rounded-md border border-stone-200 bg-stone-50 p-3"
      data-testid="suggest-reply"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Button type="button" variant="secondary" onClick={request} disabled={pending}>
          {pending ? "Preparando sugerencia…" : "Sugerir respuesta"}
        </Button>
        <span className="text-xs text-stone-500">
          El asistente solo propone un texto: no guarda ni envía nada.
          {availability.isDemo ? " Modo demostración (sin modelo de IA)." : ""}
        </span>
      </div>
      {state.status === "error" ? <ErrorView state={state} /> : null}
      {state.status === "ok" ? (
        <div
          className="space-y-2"
          data-testid="suggestion-result"
          data-blocked={state.blocked ? "1" : "0"}
        >
          {state.blocked ? (
            <>
              <p className="text-sm font-medium text-red-800">
                La sugerencia no se colocó en el borrador porque contiene datos sin verificar.
              </p>
              <p
                className="text-sm break-words whitespace-pre-wrap"
                data-testid="blocked-suggestion"
              >
                {state.text}
              </p>
              <Button type="button" variant="ghost" onClick={() => onInsert(state.text)}>
                Copiar al borrador de todas formas
              </Button>
            </>
          ) : (
            <Alert tone="success">
              Sugerencia colocada en el borrador. Revísela y edítela; no se guardó ni se envió nada.
            </Alert>
          )}
          <SuggestionMetaView meta={state.meta} />
        </div>
      ) : null}
    </div>
  );
}

export function ReservationSummaryPanel({
  reservationId,
  availability,
}: {
  reservationId: string;
  availability: AvailabilityProps;
}) {
  const [state, setState] = useState<SummaryState>({ status: "idle" });
  const [pending, startTransition] = useTransition();
  return (
    <section
      className={styles.summary}
      aria-labelledby="assistant-summary-heading"
      data-testid="reservation-summary"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="assistant-summary-heading" className="text-sm font-semibold">
          Resumen del asistente
        </h2>
        {availability.state === "ready" ? (
          <Button
            type="button"
            variant="secondary"
            disabled={pending}
            onClick={() =>
              startTransition(async () => setState(await summarizeReservationAction(reservationId)))
            }
          >
            {pending
              ? "Resumiendo…"
              : state.status === "ok"
                ? "Actualizar resumen"
                : "Generar resumen"}
          </Button>
        ) : null}
      </div>
      {availability.state === "unavailable" ? (
        <AssistantUnavailable message={availability.message} />
      ) : null}
      {state.status === "error" ? <ErrorView state={state} /> : null}
      {state.status === "ok" ? (
        <div className="space-y-2">
          <p className="text-sm whitespace-pre-wrap" data-testid="summary-text">
            {state.summary}
          </p>
          {state.highlights.length ? (
            <ul className="list-disc space-y-1 pl-5 text-sm" data-testid="summary-highlights">
              {state.highlights.map((h, i) => (
                <li key={i}>{h}</li>
              ))}
            </ul>
          ) : null}
          <SuggestionMetaView meta={state.meta} />
        </div>
      ) : availability.state === "ready" ? (
        <p className="text-xs text-stone-500">
          Resume la reserva con los datos del sistema. Los valores que el sistema no conoce se
          muestran como desconocidos.
        </p>
      ) : null}
    </section>
  );
}

export function AskPanel({ availability }: { availability: AvailabilityProps }) {
  const [state, formAction, pending] = useActionState<AnswerState, FormData>(askAssistantAction, {
    status: "idle",
  });
  const [question, setQuestion] = useState("");
  const input = useRef<HTMLFormElement>(null);
  const response = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (state.status !== "idle" && !pending) response.current?.focus();
  }, [state, pending]);
  if (availability.state === "unavailable")
    return <AssistantUnavailable message={availability.message} />;
  return (
    <div className={styles.workspace} data-testid="ask-panel">
      <form action={formAction} className={styles.prompt} ref={input}>
        <h2 className="sr-only">Consultar datos del hotel</h2>
        <Field
          label="Pregunta"
          htmlFor="question"
          hint="Solo sugerencias. Revise las fuentes antes de guardar o enviar."
        >
          <Textarea
            id="question"
            name="question"
            rows={2}
            maxLength={1000}
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
            placeholder="Por ejemplo, ¿qué debo revisar antes de las llegadas?"
            required
          />
        </Field>
        <Button type="submit" disabled={pending}>
          {pending ? "Consultando…" : "Preguntar"}
        </Button>
      </form>
      <aside className={styles.examples} aria-label="Ejemplos de consulta">
        <h2 id="examples-heading" className="sr-only">
          Puede preguntar
        </h2>
        <p className="sr-only">Elija un ejemplo y ajústelo antes de consultar.</p>
        {[
          ["Prepara el día", "¿Qué llegadas hay hoy?"],
          ["Conoce tu hotel", "¿A qué hora es la entrada?"],
          ["Cuida cada detalle", "Consulta tareas"],
          ["Tu segundo par de ojos", "Resume el día"],
          ["Entiende los resultados", "Explica el reporte del mes"],
        ].map(([title, example]) => (
          <Button
            key={example}
            type="button"
            variant="ghost"
            onClick={() => {
              setQuestion(example!);
              input.current?.querySelector<HTMLTextAreaElement>("textarea")?.focus();
            }}
          >
            <span aria-hidden="true" className={styles.suggestionIcon}>
              ↗
            </span>
            <strong>{title}</strong>
            <span>{example}</span>
          </Button>
        ))}
        <p>
          También puede pedir propuestas de reserva o tarea. Abrir una propuesta no crea registros.
        </p>
      </aside>
      <div className={styles.response} ref={response} tabIndex={-1} aria-busy={pending}>
        {state.status === "idle" ? (
          <p className={styles.idle}>
            La respuesta aparecerá aquí después de pulsar Preguntar. Los datos desconocidos y las
            limitaciones se mostrarán junto a sus fuentes.
          </p>
        ) : null}
        {state.status === "error" ? <ErrorView state={state} /> : null}
        {state.status === "ok" ? (
          <div className={styles.answer} data-testid="answer-result">
            <h2>Respuesta para revisar</h2>
            <p className="text-sm break-words whitespace-pre-wrap" data-testid="answer-text">
              {state.answer}
            </p>
            {state.proposals.map((p, i) => (
              <div
                key={i}
                className="rounded border border-stone-300 p-3"
                data-testid="assistant-proposal"
              >
                <p>{p.warning}</p>
                <dl>
                  {Object.entries(p.fields)
                    .filter(([key]) => !["tipo", "plan", "habitacion"].includes(key))
                    .map(([key, value]) => (
                      <div key={key}>
                        <dt className="inline font-medium">{key}: </dt>
                        <dd className="inline">{value}</dd>
                      </div>
                    ))}
                </dl>
                <Link href={p.href} className="underline">
                  {p.label}
                </Link>
              </div>
            ))}
            <SuggestionMetaView meta={state.meta} />
          </div>
        ) : null}
      </div>
    </div>
  );
}
