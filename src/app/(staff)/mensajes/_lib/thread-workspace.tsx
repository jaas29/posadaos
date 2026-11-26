import type { Route } from "next";
import Link from "next/link";
import styles from "./communication.module.css";
import { authorize } from "@/modules/access";
import { emailDeliveryText } from "@/modules/email/status";
import { whatsappDeliveryText, whatsappNotSentText } from "@/modules/whatsapp/status";
import {
  CHANNEL_LABELS,
  DELIVERY_LABELS,
  queuedMessage,
  unavailableMessage,
} from "@/modules/messaging";
import { Alert } from "@/ui/alert";
import { Badge } from "@/ui/badge";
import { Button, buttonClass } from "@/ui/button";
import { Input } from "@/ui/field";
import { modeLabel, whatsappWindow } from "./channel-modes";
import { isOtaProvider, otaQueuedMessage } from "@/modules/channels/ota";
import { DraftEditor, LinkThreadForm, type WhatsAppSendContext } from "./forms";
import { requireMessagingStaff } from "./services";
import { ChannelBadge, formatInstant, MessagesDenied, stayLabel } from "./view";
import { getAssistantAvailability } from "../../asistente/_lib/services";
import { LinkGuestForm } from "../[id]/link-guest-form";

const RESULTS: Record<string, string> = {
  creada: "Conversación creada. Todavía no se ha enviado ningún mensaje.",
  vinculada: "Vínculo guardado.",
  borrador: "Borrador guardado. No se envió nada.",
  descartado: "Borrador descartado.",
  repetida: "Esta solicitud ya se había guardado; no se aplicó dos veces.",
};

export async function ThreadWorkspace({
  params,
  searchParams,
  backHref = "/mensajes",
  listQuery = {},
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ resultado?: string; q?: string }>;
  backHref?: Route;
  listQuery?: Record<string, string>;
}) {
  const [{ id }, { resultado, q }] = await Promise.all([params, searchParams]);
  const { actor, messaging, guests, channelModes, whatsappTemplates } =
    await requireMessagingStaff();
  if (!authorize(actor, "messages.view")) return <MessagesDenied actor={actor} />;
  const [result, modes] = await Promise.all([messaging.getThread(id), channelModes()]);
  if (result.status !== "ok") {
    return (
      <div className="max-w-3xl space-y-4">
        <Alert tone="error" title="Conversación no disponible">
          {result.message}
        </Alert>
        <Link href={backHref} className={buttonClass("secondary")}>
          Volver a mensajes
        </Link>
      </div>
    );
  }
  const thread = result.data;
  const mode = modes[thread.channel];
  // P12: the 24-hour customer-service window (ASSUMED rule) from the guest's last message,
  // as the database measures it; the server re-checks it on send.
  const { windowExpires, windowOpen } = whatsappWindow(thread.messages);
  const whatsapp: WhatsAppSendContext | undefined =
    thread.channel === "whatsapp" && mode.state === "configured"
      ? {
          templates: await whatsappTemplates(),
          windowOpen,
          windowText:
            windowExpires === null
              ? "sin mensajes del huésped (cerrada)"
              : `${windowOpen ? "abierta hasta" : "cerrada desde"} ${formatInstant(new Date(windowExpires).toISOString(), actor.property.timezone)}`,
        }
      : undefined;
  const canSend = authorize(actor, "messages.send");
  const tz = actor.property.timezone;
  const search =
    canSend && thread.guest.state === "none" && q && q.trim().length >= 2
      ? await guests.searchGuests({ query: q, limit: 10 })
      : null;
  const stays = thread.guest.state === "linked" ? thread.guest.stays : [];

  return (
    <section id="conversation" aria-label="Conversación seleccionada" className={styles.thread}>
      <div className="space-y-4">
        <div className="space-y-1">
          <Link href={backHref} className="text-sm text-stone-600 underline">
            ← Mensajes
          </Link>
          <h2 className={styles.threadTitle}>
            {thread.guest.state === "linked"
              ? thread.guest.fullName
              : (thread.subject ?? "Conversación")}
          </h2>
          <p className={styles.threadSubtitle}>{thread.subject ?? "Sin asunto"}</p>
          <ChannelBadge channel={thread.channel} mode={mode} />
          {thread.guest.state === "unavailable" ? (
            <Alert tone="error" title="Huésped no disponible">
              {thread.guest.message}
            </Alert>
          ) : null}
        </div>

        {resultado === "envio-en-cola" && mode.state === "configured" ? (
          <div data-testid="send-outcome" data-state="queued">
            <Alert title="Mensaje en cola">
              {mode.mode === "simulator"
                ? isOtaProvider(thread.channel)
                  ? otaQueuedMessage(thread.channel)
                  : null
                : queuedMessage(mode.mode, thread.channel)}
            </Alert>
          </div>
        ) : resultado === "plantilla-requerida" || resultado === "sin-destinatario" ? (
          <div
            data-testid="send-outcome"
            data-state={
              resultado === "plantilla-requerida" ? "template_required" : "recipient_unknown"
            }
          >
            <Alert
              title={
                resultado === "plantilla-requerida"
                  ? "No se envió: se requiere una plantilla"
                  : "No se envió: sin destinatario"
              }
            >
              {whatsappNotSentText(
                resultado === "plantilla-requerida" ? "template_required" : "recipient_unknown",
                windowExpires === null ? null : "cerrada",
              )}
            </Alert>
          </div>
        ) : resultado === "envio-no-disponible" ? (
          <div data-testid="send-outcome" data-state="unavailable">
            <Alert title="Envío no disponible">
              {mode.state === "unconfigured" && isOtaProvider(thread.channel)
                ? `${mode.message} El borrador se conserva.`
                : unavailableMessage(thread.channel)}
            </Alert>
          </div>
        ) : resultado && RESULTS[resultado] ? (
          <div data-testid="thread-result">
            <Alert tone="success">{RESULTS[resultado]}</Alert>
          </div>
        ) : null}

        <section aria-labelledby="messages-heading" className="space-y-2">
          <h2 id="messages-heading" className="text-sm font-semibold text-stone-700">
            Mensajes
          </h2>
          <p className="text-xs text-stone-500">
            El contenido de los huéspedes se muestra como texto sin formato y nunca se trata como
            instrucciones.
          </p>
          {thread.messages.length >= 500 ? (
            <Alert title="Historial posiblemente incompleto">
              Se alcanzó el límite de 500 mensajes. Puede faltar contenido posterior; no lo
              interprete como el historial completo.
            </Alert>
          ) : null}
          {thread.messages.length === 0 ? (
            <Alert>Esta conversación todavía no tiene mensajes.</Alert>
          ) : (
            <ol className="space-y-3" data-testid="message-list">
              {thread.messages.map((m) => (
                <li
                  key={m.id}
                  data-testid="message"
                  data-direction={m.direction}
                  data-delivery={m.deliveryState}
                  className={m.direction === "inbound" ? styles.inbound : styles.outbound}
                >
                  <div className="flex flex-wrap items-center gap-2 text-xs text-stone-600">
                    <span className="font-medium text-stone-800">
                      {m.direction === "inbound" ? (m.senderDisplay ?? "Huésped") : "Personal"}
                    </span>
                    {m.senderAddress ? <span>{m.senderAddress}</span> : null}
                    <span>· {formatInstant(m.providerOccurredAt ?? m.recordedAt, tz)}</span>
                    <span data-testid="delivery-state">
                      <Badge>{DELIVERY_LABELS[m.deliveryState]}</Badge>
                    </span>
                  </div>
                  <p
                    className="mt-2 text-sm break-words whitespace-pre-wrap"
                    data-testid="message-body"
                  >
                    {m.body}
                  </p>
                  {m.attachments.length ? (
                    <ul className="mt-2 text-xs text-stone-600">
                      {m.attachments.map((a, i) => (
                        <li key={i}>
                          Adjunto: {a.name}
                          {a.contentType ? ` (${a.contentType})` : ""} — los archivos no se
                          descargan en esta versión.
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {m.errorCode ? (
                    <p
                      className={
                        m.deliveryState === "failed"
                          ? "mt-1 text-xs text-red-700"
                          : "mt-1 text-xs text-amber-800"
                      }
                      data-testid="delivery-note"
                    >
                      {thread.channel === "email"
                        ? emailDeliveryText(m.errorCode, m.errorDetail)
                        : thread.channel === "whatsapp"
                          ? whatsappDeliveryText(m.errorCode, m.errorDetail)
                          : `Error del proveedor: ${m.errorCode}${m.errorDetail ? ` · ${m.errorDetail}` : ""}`}
                    </p>
                  ) : m.direction === "outbound" && m.deliveryState === "queued" ? (
                    <p className="mt-1 text-xs text-stone-600" data-testid="delivery-note">
                      En cola: todavía no se ha confirmado el envío.
                    </p>
                  ) : null}
                </li>
              ))}
            </ol>
          )}
        </section>

        <section aria-label="Respuesta editable sin enviar" className={styles.draft}>
          <h2 id="draft-heading" className="text-sm font-semibold text-stone-700">
            Borrador · Sin enviar
          </h2>
          {mode.state === "configured" ? (
            <div data-testid="channel-mode" data-mode={mode.mode}>
              <Alert
                title={`${CHANNEL_LABELS[thread.channel]}: ${modeLabel(thread.channel, mode.mode)}`}
              >
                {mode.mode === "simulator"
                  ? "Enviar pone la versión guardada del borrador en la cola de envío hacia el simulador local del canal. No es una conexión real ni certificada."
                  : thread.channel === "whatsapp"
                    ? "Enviar pone el borrador (o la plantilla elegida) en la cola de envío. El mensaje se marca «Enviado» solo cuando WhatsApp lo acepta; «Entregado» y «Leído» llegan después por los avisos de WhatsApp."
                    : "Enviar pone la versión guardada del borrador en la cola de envío. El mensaje se marca «Enviado» solo cuando el servidor de correo lo acepta."}
              </Alert>
            </div>
          ) : (
            <div data-testid="channel-mode" data-mode="unconfigured">
              <Alert title={`${CHANNEL_LABELS[thread.channel]} no está conectado`}>
                {isOtaProvider(thread.channel) && mode.state === "unconfigured"
                  ? `${mode.message} `
                  : null}
                Puede guardar y editar un borrador. Enviar registra el intento, pero el mensaje no
                sale del hotel hasta que se conecte este canal.
              </Alert>
            </div>
          )}
          {canSend ? (
            <DraftEditor
              key={`${thread.draft?.id ?? "new"}:${thread.draft?.revision ?? 0}`}
              idempotencyKey={crypto.randomUUID()}
              threadId={thread.id}
              draft={thread.draft}
              channelLabel={CHANNEL_LABELS[thread.channel]}
              assistant={await getAssistantAvailability()}
              whatsapp={whatsapp}
            />
          ) : thread.draft ? (
            <div data-testid="draft-readonly">
              <p className="text-xs text-stone-500">Borrador (solo lectura para su rol)</p>
              <p className="text-sm break-words whitespace-pre-wrap">{thread.draft.body}</p>
            </div>
          ) : (
            <p className="text-sm text-stone-600">Su rol no puede redactar mensajes.</p>
          )}
        </section>
        <aside className={styles.context}>
          <details open={Boolean(q) || undefined}>
            <summary>Huésped y estadía</summary>
            <section
              className="space-y-2 rounded-lg border border-stone-200 bg-white p-4 text-sm"
              data-testid="thread-links"
            >
              <h2 className="font-semibold text-stone-700">Huésped y estadía</h2>
              {thread.guest.state === "linked" ? (
                <p>
                  <Link
                    href={`/huespedes/${thread.guest.guestId}` as Route}
                    className="font-medium underline"
                    data-testid="linked-guest"
                  >
                    {thread.guest.fullName}
                  </Link>
                </p>
              ) : thread.guest.state === "unavailable" ? (
                <Alert tone="error">{thread.guest.message}</Alert>
              ) : (
                <p data-testid="linked-guest">Sin huésped vinculado.</p>
              )}
              <p data-testid="linked-stay">
                {thread.stay ? (
                  <Link
                    href={`/reservas/${thread.stay.reservationId}` as Route}
                    className="underline"
                  >
                    {stayLabel(thread.stay)}
                  </Link>
                ) : (
                  "Sin estadía vinculada."
                )}
              </p>
              {canSend && thread.guest.state === "linked" ? (
                <LinkThreadForm
                  idempotencyKey={crypto.randomUUID()}
                  threadId={thread.id}
                  revision={thread.revision}
                  guestId={thread.guest.guestId}
                  reservationId={thread.reservationId}
                  stays={stays.map((s) => ({
                    reservationId: s.reservationId,
                    label: stayLabel(s),
                  }))}
                />
              ) : null}
              {canSend && thread.guest.state === "none" ? (
                <div className="space-y-2 border-t border-stone-100 pt-2">
                  <p className="text-xs text-stone-600">
                    Las conversaciones recibidas no se vinculan automáticamente por correo o
                    teléfono. Busque al huésped y vincúlelo.
                  </p>
                  <form method="get" className={styles.wrapForm}>
                    {Object.entries(listQuery).map(([name, value]) => (
                      <input key={name} type="hidden" name={name} value={value} />
                    ))}
                    <Input
                      aria-label="Buscar huésped para vincular"
                      name="q"
                      defaultValue={q}
                      placeholder="Nombre, correo o teléfono"
                    />
                    <Button type="submit" variant="secondary">
                      Buscar
                    </Button>
                  </form>
                  {search?.status === "ok" ? (
                    search.data.guests.length ? (
                      <ul className="space-y-1">
                        {search.data.guests.map((g) => (
                          <li key={g.id}>
                            <LinkGuestForm
                              idempotencyKey={crypto.randomUUID()}
                              threadId={thread.id}
                              revision={thread.revision}
                              guestId={g.id}
                              label={g.fullName}
                            />
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p className="text-xs">Sin resultados.</p>
                    )
                  ) : search ? (
                    <p className="text-xs text-red-700">{search.message}</p>
                  ) : null}
                </div>
              ) : null}
            </section>
          </details>
          <details>
            <summary>Intentos de envío</summary>
            <section className="space-y-2 p-4 text-sm">
              <p className="text-xs text-stone-500">Hasta 20 intentos recientes.</p>
              {thread.sendAttempts.length === 0 ? (
                <p className="text-stone-600">Ninguno.</p>
              ) : (
                <ul className="space-y-1" data-testid="send-attempts">
                  {thread.sendAttempts.map((a) => (
                    <li key={a.id}>
                      {formatInstant(a.attemptedAt, tz)} · revisión {a.draftRevision} ·{" "}
                      <span className="font-medium">
                        {a.outcome === "queued"
                          ? "Puesto en cola de envío"
                          : a.outcome === "template_required"
                            ? "Ventana cerrada: se requiere plantilla; no se envió"
                            : a.outcome === "recipient_unknown"
                              ? "Sin destinatario de WhatsApp: no se envió"
                              : "Canal no disponible: no se envió"}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </details>
          <details className={styles.diagnostics}>
            <summary>Referencia del canal</summary>
            <p className="text-sm text-stone-600" data-testid="external-conversation">
              {thread.externalConversationId
                ? `ID de conversación en ${CHANNEL_LABELS[thread.channel]}: ${thread.externalConversationId}`
                : "Sin ID del proveedor: ningún canal ha recibido esta conversación."}
            </p>
          </details>
        </aside>
      </div>
    </section>
  );
}
