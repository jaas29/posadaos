import type { Metadata, Route } from "next";
import Link from "next/link";
import { DetailPanel } from "@/ui/detail-panel";
import { authorize } from "@/modules/access";
import { CHANNELS, CHANNEL_LABELS, isChannel } from "@/modules/messaging";
import { Alert } from "@/ui/alert";
import { buttonClass } from "@/ui/button";
import { Select } from "@/ui/field";
import { PageHeader, StateLabel } from "@/ui/workspace";
import { modeLabel } from "./_lib/channel-modes";
import { requireMessagingStaff } from "./_lib/services";
import { ChannelBadge, formatInstant, MessagesDenied, stayLabel } from "./_lib/view";
import { ThreadRegister } from "./_lib/thread-register";
import { ThreadWorkspace } from "./_lib/thread-workspace";
import styles from "./_lib/communication.module.css";

export const metadata: Metadata = { title: "Mensajes" };

export default async function InboxPage({
  searchParams,
}: {
  searchParams: Promise<{
    canal?: string;
    pendientes?: string;
    desde?: string;
    conversacion?: string;
    resultado?: string;
    q?: string;
  }>;
}) {
  const { actor, messaging, channelModes } = await requireMessagingStaff();
  if (!authorize(actor, "messages.view")) return <MessagesDenied actor={actor} />;
  const { canal, pendientes, desde, conversacion, resultado, q } = await searchParams;
  const awaiting = pendientes === "1";
  const parsedOffset = Number(desde ?? 0);
  const offset = Number.isInteger(parsedOffset) && parsedOffset >= 0 ? parsedOffset : 0;
  const channel = isChannel(canal) ? canal : undefined;
  const [pendingPage, allThreads, modes] = await Promise.all([
    awaiting ? messaging.listThreadsAwaitingReplyPage({ channel, limit: 50, offset }) : null,
    awaiting ? null : messaging.listThreads({ channel }),
    channelModes(),
  ]);
  const threads = pendingPage
    ? pendingPage.status === "ok"
      ? { status: "ok" as const, data: pendingPage.data.threads }
      : pendingPage
    : allThreads!;
  const pageHref = (position: number) => {
    const query = new URLSearchParams({ pendientes: "1", desde: String(position) });
    if (channel) query.set("canal", channel);
    return `/mensajes?${query}` as Route;
  };
  const anyConfigured = CHANNELS.some((c) => modes[c].state === "configured");
  const tz = actor.property.timezone;
  const listQuery: Record<string, string> = {};
  if (channel) listQuery.canal = channel;
  if (awaiting) {
    listQuery.pendientes = "1";
    listQuery.desde = String(offset);
  }
  const listSearch = new URLSearchParams(listQuery).toString();
  const backHref = `/mensajes${listSearch ? `?${listSearch}` : ""}` as Route;

  const threadHref = (id: string) => {
    const query = new URLSearchParams();
    if (channel) query.set("canal", channel);
    if (awaiting) {
      query.set("pendientes", "1");
      query.set("desde", String(offset));
    }
    return `/mensajes/${id}${query.size ? `?${query}` : ""}` as Route;
  };
  return (
    <div className={styles.page}>
      <PageHeader
        title="Mensajes"
        eyebrow={`Recepción / ${actor.property.name}`}
        description="Conversaciones y borradores revisados por el personal."
        actions={
          authorize(actor, "messages.send") ? (
            <Link href="/mensajes/nueva" className={buttonClass("primary")}>
              Nueva conversación
            </Link>
          ) : undefined
        }
      />
      <details className={styles.channels} data-testid="channel-status">
        <summary>
          {anyConfigured ? "Estado de los canales" : "Ningún canal de mensajería está conectado"}
        </summary>
        <p>
          Puede preparar borradores. Solo los canales configurados pueden enviar y recibir; un
          intento no disponible nunca se presenta como entregado.
        </p>
        <ul className={styles.channelList}>
          {CHANNELS.map((c) => {
            const m = modes[c];
            return (
              <li
                key={c}
                data-channel={c}
                data-state={m.state === "configured" ? "configured" : "unavailable"}
                data-mode={m.state === "configured" ? m.mode : "unconfigured"}
              >
                <StateLabel tone={m.state === "configured" ? "information" : "attention"}>
                  {CHANNEL_LABELS[c]}:{" "}
                  {m.state === "configured" ? modeLabel(c, m.mode) : "no configurado"}
                </StateLabel>
                {m.state !== "configured" ? <p>{m.message}</p> : null}
              </li>
            );
          })}
        </ul>
      </details>
      {conversacion ? (
        <a href="#conversation" className="text-sm underline">
          Ir a la conversación seleccionada
        </a>
      ) : null}
      <div className={styles.inbox}>
        <section className={styles.rail} aria-label="Lista de conversaciones">
          <form method="get" action="/mensajes" className={styles.filters}>
            <label>
              Canal
              <Select name="canal" defaultValue={channel ?? ""}>
                <option value="">Todos los canales</option>
                {CHANNELS.map((c) => (
                  <option key={c} value={c}>
                    {CHANNEL_LABELS[c]}
                  </option>
                ))}
              </Select>
            </label>
            <label className={styles.check}>
              <input type="checkbox" name="pendientes" value="1" defaultChecked={awaiting} /> Sin
              responder
            </label>
            <button type="submit" className={buttonClass("secondary")}>
              Filtrar
            </button>
          </form>
          {pendingPage?.status === "ok" ? (
            <div aria-label="Conversaciones sin responder" className={styles.count}>
              <p>{pendingPage.data.total} conversaciones sin responder.</p>
              {pendingPage.data.completeness === "partial" ? (
                <Alert title="Información parcial">
                  No se pudieron cargar algunos huéspedes vinculados. El total de conversaciones
                  está completo.
                </Alert>
              ) : null}
              <nav aria-label="Páginas de conversaciones" className={styles.pagination}>
                {offset > 0 ? (
                  <Link href={pageHref(Math.max(0, offset - 50))}>Anterior</Link>
                ) : null}
                {pendingPage.data.hasMore ? (
                  <Link href={pageHref(offset + 50)}>Siguiente</Link>
                ) : null}
              </nav>
            </div>
          ) : threads.status === "ok" ? (
            <p className={styles.count}>
              {threads.data.length} conversaciones cargadas · Todas (hasta 100 más recientes).
            </p>
          ) : null}
          {threads.status !== "ok" ? (
            <Alert tone="error" title="No se pudieron cargar las conversaciones">
              {threads.message}
            </Alert>
          ) : threads.data.length === 0 ? (
            <Alert
              title={
                awaiting ? "Sin conversaciones pendientes en esta página" : "Sin conversaciones"
              }
            >
              {awaiting
                ? "No hay conversaciones sin responder en esta página."
                : channel
                  ? `No hay conversaciones de ${CHANNEL_LABELS[channel]}.`
                  : "Todavía no hay conversaciones en este hotel."}
            </Alert>
          ) : (
            <ThreadRegister
              rows={threads.data.map((t) => {
                const name =
                  t.guest.state === "linked"
                    ? t.guest.fullName
                    : t.guest.state === "unavailable"
                      ? "Huésped no disponible"
                      : "Sin huésped vinculado";
                return {
                  id: t.id,
                  search: `${name} ${t.subject ?? ""}`,
                  current: conversacion === t.id,
                  content: (
                    <div className={styles.row}>
                      <Link
                        href={threadHref(t.id)}
                        className={styles.threadLink}
                        aria-current={conversacion === t.id ? "page" : undefined}
                      >
                        {name}
                      </Link>
                      <ChannelBadge channel={t.channel} mode={modes[t.channel]} />
                      <p>{t.subject ?? "Sin asunto"}</p>
                      <p className={styles.secondary}>
                        {t.stay ? stayLabel(t.stay) : "Sin estadía vinculada"}
                      </p>
                      <p className={styles.secondary}>
                        {t.lastMessageAt ? formatInstant(t.lastMessageAt, tz) : "Sin mensajes"}
                      </p>
                      {t.hasDraft ? <StateLabel>Borrador · Sin enviar</StateLabel> : null}
                      <DetailPanel
                        title={`Conversación: ${t.subject ?? CHANNEL_LABELS[t.channel]}`}
                        href={threadHref(t.id)}
                      >
                        <p>{name}</p>
                        <ChannelBadge channel={t.channel} mode={modes[t.channel]} />
                        <p>{t.stay ? stayLabel(t.stay) : "Sin estadía vinculada"}</p>
                        <p>
                          {t.hasDraft
                            ? "Hay un borrador pendiente de revisión; no se ha enviado."
                            : "Sin borrador activo."}
                        </p>
                      </DetailPanel>
                    </div>
                  ),
                };
              })}
            />
          )}
        </section>
        {conversacion ? (
          <ThreadWorkspace
            backHref={backHref}
            listQuery={listQuery}
            params={Promise.resolve({ id: conversacion })}
            searchParams={Promise.resolve({ resultado, q })}
          />
        ) : (
          <section className={styles.choose}>
            <p className={styles.eyebrow}>Bandeja de recepción</p>
            <h2>Elija una conversación</h2>
            <p>
              Abra un hilo de la lista para leer su historial y preparar una respuesta. Los
              borradores se guardan y envían solo mediante las acciones del personal.
            </p>
            <p className={styles.secondary}>
              Sin responder muestra el total y las páginas calculados por el sistema. Todas muestra
              hasta las 100 conversaciones más recientes.
            </p>
          </section>
        )}
      </div>
    </div>
  );
}
