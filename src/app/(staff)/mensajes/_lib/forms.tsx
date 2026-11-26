"use client";

import styles from "./communication.module.css";
import {
  startTransition,
  useActionState,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { SuggestReply, type AvailabilityProps } from "../../asistente/_lib/panels";
import { Alert } from "@/ui/alert";
import { Button } from "@/ui/button";
import { Field, Input, Select, Textarea } from "@/ui/field";
import { CHANNELS, CHANNEL_LABELS } from "@/modules/messaging/channels";
import { MAX_DRAFT_LENGTH } from "@/modules/messaging/validation";
import { createThreadAction, draftAction, linkThreadAction, saveDraftAction } from "./actions";
import type { MessagingFormState } from "./form-state";

type Action = (prev: MessagingFormState, formData: FormData) => Promise<MessagingFormState>;

/** useActionState without automatic reset, so typed text survives a rejected submission. */
function useMessagingForm(action: Action) {
  const [state, formAction, pending] = useActionState(action, { status: "idle" });
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (pending) return;
    const formData = new FormData(event.currentTarget);
    const submitter = (event.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | null;
    if (submitter?.name) formData.set(submitter.name, submitter.value);
    startTransition(() => formAction(formData));
  };
  return { state, formAction, pending, onSubmit };
}

function FormAlert({ state }: { state: MessagingFormState }) {
  const summary = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (state.status === "error") summary.current?.focus();
  }, [state]);
  if (state.status !== "error") return null;
  return (
    <div ref={summary} tabIndex={-1} data-testid="messaging-outcome" data-code={state.code ?? ""}>
      <Alert tone="error" title={state.title}>
        {state.message}
        {state.field && ["body", "channel", "reservationId", "subject"].includes(state.field) ? (
          <p>
            <a className="underline" href={`#${state.field}`}>
              Revisar el campo
            </a>
          </p>
        ) : null}
      </Alert>
    </div>
  );
}

const errorFor = (state: MessagingFormState, name: string) =>
  state.field === name ? state.message : undefined;

export interface StayOption {
  reservationId: string;
  label: string;
}

export function CreateThreadForm({
  idempotencyKey,
  guestId,
  stays,
  channelHint,
}: {
  channelHint?: string;
  idempotencyKey: string;
  guestId: string;
  stays: StayOption[];
}) {
  const { state, formAction, pending, onSubmit } = useMessagingForm(createThreadAction);
  const v = state.values;
  return (
    <form action={formAction} onSubmit={onSubmit} className="space-y-4">
      <input type="hidden" name="idempotencyKey" value={state.idempotencyKey ?? idempotencyKey} />
      <input type="hidden" name="guestId" value={guestId} />
      <FormAlert state={state} />
      <div className={styles.formFields}>
        <Field
          label="Canal"
          htmlFor="channel"
          hint={channelHint ?? "Crear una conversación no envía mensajes."}
          error={errorFor(state, "channel")}
        >
          <Select id="channel" name="channel" defaultValue={v?.channel ?? "email"}>
            {CHANNELS.map((c) => (
              <option key={c} value={c}>
                {CHANNEL_LABELS[c]}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label="Estadía (opcional)"
          htmlFor="reservationId"
          error={errorFor(state, "reservationId")}
        >
          <Select id="reservationId" name="reservationId" defaultValue={v?.reservationId ?? ""}>
            <option value="">Sin estadía</option>
            {stays.map((s) => (
              <option key={s.reservationId} value={s.reservationId}>
                {s.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Asunto (opcional)" htmlFor="subject" error={errorFor(state, "subject")}>
          <Input id="subject" name="subject" maxLength={200} defaultValue={v?.subject} />
        </Field>
      </div>
      <Button type="submit" disabled={pending}>
        Crear conversación
      </Button>
    </form>
  );
}

export function LinkThreadForm({
  idempotencyKey,
  threadId,
  revision,
  guestId,
  reservationId,
  stays,
}: {
  idempotencyKey: string;
  threadId: string;
  revision: number;
  guestId: string;
  reservationId: string | null;
  stays: StayOption[];
}) {
  const { state, formAction, pending, onSubmit } = useMessagingForm(linkThreadAction);
  return (
    <form action={formAction} onSubmit={onSubmit} className="space-y-3">
      <input type="hidden" name="idempotencyKey" value={state.idempotencyKey ?? idempotencyKey} />
      <input type="hidden" name="threadId" value={threadId} />
      <input type="hidden" name="expectedRevision" value={revision} />
      <input type="hidden" name="guestId" value={guestId} />
      <FormAlert state={state} />
      <Field label="Estadía vinculada" htmlFor="link-reservation">
        <Select
          id="link-reservation"
          name="reservationId"
          defaultValue={state.values?.reservationId ?? reservationId ?? ""}
        >
          <option value="">Sin estadía</option>
          {stays.map((s) => (
            <option key={s.reservationId} value={s.reservationId}>
              {s.label}
            </option>
          ))}
        </Select>
      </Field>
      <Button type="submit" variant="secondary" disabled={pending}>
        Guardar vínculo
      </Button>
    </form>
  );
}

export interface WhatsAppTemplateOption {
  id: string;
  name: string;
  languageCode: string;
  bodyPreview: string;
  paramCount: number;
}

/** P12: WhatsApp send context (approved templates and the customer-service window state). */
export interface WhatsAppSendContext {
  templates: WhatsAppTemplateOption[];
  windowOpen: boolean;
  /** Spanish description of the window (e.g. "abierta hasta 4 nov 2026, 10:00"). */
  windowText: string;
}

function WhatsAppTemplatePicker({ context }: { context: WhatsAppSendContext }) {
  const [selected, setSelected] = useState("");
  const template = context.templates.find((t) => t.id === selected) ?? null;
  return (
    <div className="space-y-2 rounded-md border border-stone-200 p-3" data-testid="whatsapp-send">
      <p className="text-xs text-stone-700" data-testid="whatsapp-window">
        Ventana de atención de WhatsApp: {context.windowText}.{" "}
        {context.windowOpen
          ? "Puede enviar el borrador como texto libre."
          : "Fuera de la ventana solo se puede enviar una plantilla aprobada."}
      </p>
      <Field
        label="Plantilla aprobada"
        htmlFor="templateId"
        hint="Con una plantilla se envía su texto aprobado, no el borrador."
      >
        <Select
          id="templateId"
          name="templateId"
          value={selected}
          onChange={(e) => setSelected(e.target.value)}
        >
          <option value="">Sin plantilla (texto libre del borrador)</option>
          {context.templates.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name} ({t.languageCode})
            </option>
          ))}
        </Select>
      </Field>
      {context.templates.length === 0 ? (
        <p className="text-xs text-stone-600">
          No hay plantillas aprobadas registradas para este hotel.
        </p>
      ) : null}
      {template ? (
        <div className="space-y-2">
          <p className="text-xs whitespace-pre-wrap text-stone-700" data-testid="template-preview">
            {template.bodyPreview}
          </p>
          {Array.from({ length: template.paramCount }, (_, i) => (
            <Field
              key={`${template.id}-${i}`}
              label={`Parámetro {{${i + 1}}}`}
              htmlFor={`param${i + 1}`}
            >
              <Input id={`param${i + 1}`} name={`param${i + 1}`} maxLength={1000} required />
            </Field>
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function DraftEditor({
  idempotencyKey,
  threadId,
  draft,
  channelLabel,
  assistant,
  whatsapp,
}: {
  idempotencyKey: string;
  threadId: string;
  draft: { id: string; body: string; revision: number } | null;
  channelLabel: string;
  /** P18: optional read-only reply suggestions that only fill this textarea. */
  assistant?: AvailabilityProps;
  /** P12: present for a configured WhatsApp thread. */
  whatsapp?: WhatsAppSendContext;
}) {
  const save = useMessagingForm(saveDraftAction);
  const control = useMessagingForm(draftAction);
  const editor = useRef<HTMLDivElement>(null);
  return (
    <div className="min-w-0 space-y-3" data-testid="draft-editor" ref={editor}>
      {assistant ? (
        <SuggestReply
          threadId={threadId}
          availability={assistant}
          onInsert={(text) => {
            // Fills the uncontrolled textarea only; saving/sending stay explicit staff actions.
            const body =
              editor.current?.querySelector<HTMLTextAreaElement>('textarea[name="body"]');
            if (!body) return;
            body.value = text.slice(0, MAX_DRAFT_LENGTH);
            body.focus();
          }}
        />
      ) : null}
      <form action={save.formAction} onSubmit={save.onSubmit} className="space-y-3">
        <input
          type="hidden"
          name="idempotencyKey"
          value={save.state.idempotencyKey ?? idempotencyKey}
        />
        <input type="hidden" name="threadId" value={threadId} />
        {draft ? (
          <>
            <input type="hidden" name="draftId" value={draft.id} />
            <input type="hidden" name="expectedRevision" value={draft.revision} />
          </>
        ) : null}
        <FormAlert state={save.state} />
        <Field
          label="Borrador"
          htmlFor="body"
          hint="Un borrador no se envía: queda guardado aquí hasta que alguien lo envíe explícitamente."
          error={errorFor(save.state, "body")}
        >
          <Textarea
            id="body"
            name="body"
            rows={6}
            maxLength={MAX_DRAFT_LENGTH}
            defaultValue={draft?.body ?? ""}
          />
        </Field>
        <Button type="submit" variant="secondary" disabled={save.pending}>
          {draft ? "Guardar cambios del borrador" : "Guardar borrador"}
        </Button>
      </form>
      {draft ? (
        <form action={control.formAction} onSubmit={control.onSubmit} className="space-y-3">
          <input
            type="hidden"
            name="idempotencyKey"
            value={control.state.idempotencyKey ?? `${idempotencyKey}-control`}
          />
          <input type="hidden" name="threadId" value={threadId} />
          <input type="hidden" name="draftId" value={draft.id} />
          <input type="hidden" name="expectedRevision" value={draft.revision} />
          <FormAlert state={control.state} />
          {whatsapp ? <WhatsAppTemplatePicker context={whatsapp} /> : null}
          <div className="flex flex-wrap items-center gap-2">
            <Button type="submit" name="intent" value="send" disabled={control.pending}>
              Enviar por {channelLabel}
            </Button>
            <Button
              type="submit"
              name="intent"
              value="discard"
              variant="ghost"
              disabled={control.pending}
            >
              Descartar borrador
            </Button>
          </div>
          <p className="text-xs text-stone-500">
            Enviar usa la versión guardada (revisión {draft.revision}). Guarde los cambios antes de
            enviar.
          </p>
        </form>
      ) : null}
    </div>
  );
}
