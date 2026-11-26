import type { Metadata } from "next";
import Link from "next/link";
import { addDays, formatLocalDate, localToday } from "@/contracts/dates";
import { authorize } from "@/modules/access";
import { Alert } from "@/ui/alert";
import { RecordHeader, RoomMarker, StateLabel } from "@/ui/workspace";
import { RoomOccupancy } from "../../_lib/room-context";
import styles from "../../operations.module.css";
import { buttonClass } from "@/ui/button";
import { ReadinessForm } from "../../_lib/forms";
import { OperationsDenied } from "../../_lib/guard";
import { KIND_LABELS, READINESS_LABELS, STATUS_LABELS } from "../../_lib/labels";
import { requireOperationsStaff } from "../../_lib/services";

export const metadata: Metadata = { title: "Habitación" };

const RESULTS: Record<string, string> = {
  lista: "Habitación registrada como lista.",
  pendiente: "Habitación registrada como pendiente de limpieza.",
  repetida: "Esta solicitud ya se había guardado; no se aplicó dos veces.",
};

export default async function RoomOperationsPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ resultado?: string }>;
}) {
  const [{ id }, { resultado }] = await Promise.all([params, searchParams]);
  const { actor, operations, loadRooms, reservations } = await requireOperationsStaff();
  if (!authorize(actor, "operations.manage")) return <OperationsDenied actor={actor} />;
  const rooms = await loadRooms();
  const room = rooms?.find((r) => r.id === id);
  if (!room)
    return (
      <div className="space-y-4">
        <Alert tone="error">
          {rooms
            ? "La habitación no existe en este hotel."
            : "No se pudieron cargar las habitaciones. Intente de nuevo."}
        </Alert>
        <Link href="/operaciones" className={buttonClass("secondary")}>
          Volver a operaciones
        </Link>
      </div>
    );
  const today = localToday(actor.property.timezone);
  const [board, tasks, blocks, calendar] = await Promise.all([
    operations.readRoomBoard(today),
    operations.listTasks({ roomId: room.id }),
    operations.listBlocks({ from: today, to: addDays(today, 732), roomId: room.id }),
    reservations.getCalendarDisplay({ from: today, to: addDays(today, 1) }),
  ]);
  const row = board.status === "ok" ? board.data.find((r) => r.roomId === room.id) : undefined;
  const readiness = row?.readiness ?? "unknown";
  const roomBlocks = blocks.status === "ok" ? blocks.data : [];

  return (
    <div className="space-y-6">
      {resultado && RESULTS[resultado] ? (
        <Alert tone={resultado === "repetida" ? "info" : "success"}>
          <span data-testid="room-result">{RESULTS[resultado]}</span>
        </Alert>
      ) : null}
      <RecordHeader
        title={`Habitación ${room.code}`}
        eyebrow="PREPARACIÓN DE HABITACIÓN"
        back={{ href: "/operaciones", label: "Operaciones" }}
        description={`${room.name} · ${room.roomTypeName} · hoy ${formatLocalDate(today)} · ${actor.property.timezone}`}
        identity={<RoomMarker code={room.code} />}
        status={
          <StateLabel
            tone={
              readiness === "clean"
                ? "positive"
                : readiness === "out_of_service"
                  ? "critical"
                  : "neutral"
            }
          >
            <span data-testid="room-readiness">{READINESS_LABELS[readiness]}</span>
          </StateLabel>
        }
      />
      <dl className={styles.facts}>
        <div>
          <dt>Ocupación · calendario local</dt>
          <dd>
            <RoomOccupancy
              entries={
                calendar.status === "ok" && calendar.data.inventorySource === "posadaos"
                  ? calendar.data.entries
                  : null
              }
              roomId={room.id}
            />
          </dd>
        </div>
        <div>
          <dt>Última verificación de limpieza</dt>
          <dd>
            {row?.lastRecord
              ? `${row.lastRecord.state === "clean" ? "Lista" : "Pendiente"} · ${row.lastRecord.reason}`
              : "Sin registro disponible"}
          </dd>
        </div>
        <div>
          <dt>Períodos fuera de servicio</dt>
          <dd>
            {blocks.status === "ok" ? `${roomBlocks.length} vigentes o próximos` : "Sin verificar"}{" "}
            ·{" "}
            <Link className={styles.link} href="/operaciones/bloqueos">
              Ver períodos
            </Link>
          </dd>
        </div>
      </dl>
      {calendar.status !== "ok" ? (
        <Alert tone="error" title="Ocupación no disponible">
          {calendar.message}
        </Alert>
      ) : calendar.data.inventorySource !== "posadaos" ? (
        <p className={styles.note}>
          Consulte la ocupación de Cloudbeds en el calendario. Un registro local de limpieza no
          confirma disponibilidad para vender.
        </p>
      ) : null}
      {blocks.status !== "ok" ? (
        <Alert tone="error" title="Bloqueos no disponibles">
          {blocks.message}
        </Alert>
      ) : null}
      {board.status !== "ok" ? (
        <Alert tone="error" title="Estado no disponible">
          {board.message} Se muestra como desconocido; nunca se asume limpia.
        </Alert>
      ) : null}
      {row && row.openTurnoverNeeds > 0 ? (
        <p className="text-sm text-amber-800">
          Hay {row.openTurnoverNeeds} salida(s) registradas que requieren limpieza en esta
          habitación.
        </p>
      ) : null}
      {roomBlocks.length ? (
        <Alert tone="info" title="Fuera de servicio">
          {roomBlocks
            .map(
              (b) =>
                `${formatLocalDate(b.arrival)} → ${formatLocalDate(b.departure)} (${b.reason})`,
            )
            .join("; ")}
        </Alert>
      ) : null}

      <section className={styles.surface}>
        <h2 className="mb-4">Registrar preparación</h2>
        <ReadinessForm
          roomId={room.id}
          roomCode={room.code}
          idempotencyKey={crypto.randomUUID()}
          tasks={
            tasks.status === "ok"
              ? tasks.data
                  .filter((t) => t.kind === "cleaning")
                  .map((t) => ({ id: t.id, title: t.title }))
              : []
          }
        />
        <p className="mt-2 text-xs text-stone-500">
          Registrar «lista» es una decisión explícita, distinta de completar una tarea de limpieza,
          y no cambia la disponibilidad para la venta (eso lo controla «Fuera de servicio»).
        </p>
      </section>

      <section className={styles.surface}>
        <div className={styles.heading}>
          <h2 className="font-semibold">Tareas de esta habitación</h2>
          <Link
            href={`/operaciones/tareas/nueva?habitacion=${room.id}`}
            className={buttonClass("secondary")}
          >
            Nueva tarea para {room.code}
          </Link>
        </div>
        {tasks.status !== "ok" ? (
          <Alert tone="error">{tasks.message}</Alert>
        ) : tasks.data.length === 0 ? (
          <p className="mt-1 text-stone-600">Sin tareas.</p>
        ) : (
          <ul className={styles.history}>
            {tasks.data.map((t) => (
              <li key={t.id}>
                <Link href={`/operaciones/tareas/${t.id}`} className="text-brand-700 underline">
                  {t.title}
                </Link>{" "}
                · {KIND_LABELS[t.kind]} · {STATUS_LABELS[t.status]}
              </li>
            ))}
          </ul>
        )}
      </section>
      <section className={styles.surface} aria-labelledby="verification-heading">
        <h2 id="verification-heading">Último registro de preparación</h2>
        {row?.lastRecord ? (
          <dl className={styles.facts}>
            <div>
              <dt>Estado registrado</dt>
              <dd>{row.lastRecord.state === "clean" ? "Lista" : "Pendiente"}</dd>
            </div>
            <div>
              <dt>Desde la noche</dt>
              <dd>{formatLocalDate(row.lastRecord.effectiveFrom)}</dd>
            </div>
            <div>
              <dt>Registrado · UTC</dt>
              <dd>
                {new Intl.DateTimeFormat("es-CR", {
                  dateStyle: "medium",
                  timeStyle: "short",
                  timeZone: "UTC",
                }).format(new Date(row.lastRecord.recordedAt))}
              </dd>
            </div>
            <div className={styles.full}>
              <dt>Verificación o motivo</dt>
              <dd>{row.lastRecord.reason}</dd>
            </div>
          </dl>
        ) : (
          <p className={styles.note}>
            No hay una verificación disponible. La habitación no se asume limpia.
          </p>
        )}
        <p className={styles.note}>
          Esta vista muestra el último registro disponible; no presenta un historial completo de
          preparación.
        </p>
      </section>
      <Link href="/operaciones" className={buttonClass("secondary")}>
        Volver a operaciones
      </Link>
    </div>
  );
}
