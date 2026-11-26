import type { Metadata } from "next";
import Link from "next/link";
import { addDays, formatLocalDate, isLocalDate, localToday } from "@/contracts/dates";
import { authorize } from "@/modules/access";
import { Alert } from "@/ui/alert";
import { buttonClass } from "@/ui/button";
import { Field, Input } from "@/ui/field";
import {
  DataTableFrame,
  ListToolbar,
  PageHeader,
  RoomMarker,
  SectionNav,
  StateLabel,
} from "@/ui/workspace";
import { OperationsDenied } from "./_lib/guard";
import { KIND_LABELS, READINESS_LABELS, STATUS_LABELS } from "./_lib/labels";
import { RoomOccupancy } from "./_lib/room-context";
import { requireOperationsStaff } from "./_lib/services";
import styles from "./operations.module.css";

export const metadata: Metadata = { title: "Operaciones" };

export default async function OperationsPage({
  searchParams,
}: {
  searchParams: Promise<{ fecha?: string; tipo?: string }>;
}) {
  const { actor, operations, loadRooms, reservations } = await requireOperationsStaff();
  if (!authorize(actor, "operations.manage")) return <OperationsDenied actor={actor} />;
  const today = localToday(actor.property.timezone);
  const { fecha, tipo } = await searchParams;
  const night = fecha && isLocalDate(fecha) ? fecha : today;
  const kind = tipo === "maintenance" ? "maintenance" : "cleaning";
  const [rooms, board, tasks, blocks, staff, calendar] = await Promise.all([
    loadRooms(),
    operations.readRoomBoard(night),
    operations.listTasks({ status: ["open", "in_progress"] }),
    operations.listBlocks({ from: night, to: addDays(night, 732) }),
    operations.listStaff(),
    reservations.getCalendarDisplay({ from: night, to: addDays(night, 1) }),
  ]);
  const boardByRoom = new Map(board.status === "ok" ? board.data.map((r) => [r.roomId, r]) : []);
  const staffName = new Map(
    staff.status === "ok" ? staff.data.map((s) => [s.membershipId, s.displayName]) : [],
  );
  const roomCode = new Map((rooms ?? []).map((r) => [r.id, r.code]));
  const entries =
    calendar.status === "ok" && calendar.data.inventorySource === "posadaos"
      ? calendar.data.entries
      : null;
  const visibleTasks = tasks.status === "ok" ? tasks.data.filter((t) => t.kind === kind) : [];
  const viewLink = (value: string) => `/operaciones?fecha=${night}&tipo=${value}` as const;
  return (
    <div className={styles.workspace}>
      <PageHeader
        title="Operaciones"
        eyebrow="LIMPIEZA Y MANTENIMIENTO"
        description={`${actor.property.name} · noche del ${formatLocalDate(night)} · ${actor.property.timezone}`}
        actions={
          <>
            <Link href="/operaciones/bloqueos" className={buttonClass("secondary")}>
              Fuera de servicio
            </Link>
            <Link href="/operaciones/tareas/nueva" className={buttonClass("primary")}>
              Nueva tarea
            </Link>
          </>
        }
      />
      <SectionNav
        label="Vistas de operaciones"
        items={[
          { href: viewLink("cleaning"), label: "Limpieza", current: kind === "cleaning" },
          {
            href: viewLink("maintenance"),
            label: "Mantenimiento",
            current: kind === "maintenance",
          },
        ]}
      />
      <ListToolbar summary="La preparación, la ocupación y los bloqueos son estados distintos. Completar una tarea no registra la habitación como lista.">
        <form method="get" className="flex flex-wrap items-end gap-3">
          <input type="hidden" name="tipo" value={kind} />
          <Field label="Noche" htmlFor="ops-night">
            <Input id="ops-night" type="date" name="fecha" defaultValue={night} />
          </Field>
          <button type="submit" className={buttonClass("secondary")}>
            Ver
          </button>
        </form>
      </ListToolbar>
      <section className={styles.section} aria-labelledby="rooms-heading" data-testid="room-board">
        <div className={styles.heading}>
          <h2 id="rooms-heading">Registro de habitaciones</h2>
          <span className={styles.note}>
            {rooms ? `${rooms.length} habitaciones` : "Inventario no disponible"}
          </span>
        </div>
        {!rooms ? (
          <Alert tone="error">No se pudieron cargar las habitaciones. Intente de nuevo.</Alert>
        ) : null}
        {board.status !== "ok" ? (
          <Alert tone="error" title="No se pudo leer el estado de las habitaciones">
            {board.message} El estado se muestra como desconocido; nunca se asume limpia.
          </Alert>
        ) : null}
        {calendar.status !== "ok" ? (
          <Alert tone="error" title="Ocupación no disponible">
            {calendar.message} La preparación no confirma ocupación ni disponibilidad.
          </Alert>
        ) : entries === null ? (
          <p className={styles.note}>
            Ocupación sin verificar aquí: consulte la fuente de Cloudbeds en el calendario. La
            preparación es un registro local.
          </p>
        ) : (
          <p className={styles.note}>
            Ocupación según el calendario local; una habitación sin estadía no confirma
            disponibilidad para vender.
          </p>
        )}
        {(["dirty", "unknown", "clean", "out_of_service"] as const).map((state) => {
          const group = (rooms ?? []).filter(
            (room) => (boardByRoom.get(room.id)?.readiness ?? "unknown") === state,
          );
          if (!group.length) return null;
          return (
            <div key={state} className={styles.roomGroup}>
              <h3>
                {READINESS_LABELS[state]} · {group.length}
              </h3>
              <div className={styles.register}>
                {group.map((room) => {
                  const open =
                    tasks.status === "ok"
                      ? tasks.data.filter((t) => t.roomId === room.id).length
                      : null;
                  return (
                    <article
                      key={room.id}
                      className={styles.room}
                      data-room={room.code}
                      data-readiness={state}
                    >
                      <Link
                        href={`/operaciones/habitaciones/${room.id}`}
                        aria-label={`Gestionar habitación ${room.code}`}
                      >
                        <RoomMarker code={room.code} />
                      </Link>
                      <div>
                        <strong>{room.roomTypeName}</strong>
                        <div className="mt-2">
                          <RoomOccupancy entries={entries} roomId={room.id} />
                        </div>
                        <p className={styles.note}>
                          {open === null
                            ? "Tareas abiertas: sin verificar"
                            : `${open} tareas abiertas`}
                        </p>
                        <p>
                          <Link href={`/operaciones/habitaciones/${room.id}`}>
                            Ver preparación →
                          </Link>
                        </p>
                      </div>
                    </article>
                  );
                })}
              </div>
            </div>
          );
        })}
      </section>
      <section className={styles.section} aria-labelledby="tasks-heading" data-testid="task-list">
        <div className={styles.heading}>
          <h2 id="tasks-heading">{KIND_LABELS[kind]} · tareas pendientes y en curso</h2>
          <span className={styles.note}>
            {tasks.status === "ok" ? `${visibleTasks.length} tareas` : "Total sin verificar"}
          </span>
        </div>
        {staff.status !== "ok" ? (
          <Alert tone="info">
            No se pudo cargar el personal. Las asignaciones no están verificadas.
          </Alert>
        ) : null}
        <DataTableFrame
          className={styles.tasks}
          caption={`Tareas de ${KIND_LABELS[kind].toLowerCase()}`}
          state={
            tasks.status !== "ok" ? (
              <Alert tone="error">{tasks.message}</Alert>
            ) : !visibleTasks.length ? (
              <p className={styles.note}>
                No hay tareas abiertas de {KIND_LABELS[kind].toLowerCase()}.
              </p>
            ) : undefined
          }
        >
          <thead>
            <tr>
              {["Tarea", "Habitación", "Fecha prevista", "Asignada a", "Estado / próximo paso"].map(
                (label) => (
                  <th key={label} scope="col">
                    {label}
                  </th>
                ),
              )}
            </tr>
          </thead>
          <tbody>
            {visibleTasks.map((t) => (
              <tr key={t.id} data-task-id={t.id}>
                <td>
                  <Link
                    href={`/operaciones/tareas/${t.id}`}
                    className={`${styles.link} ${styles.taskTitle}`}
                  >
                    {t.title}
                  </Link>
                  <p className={styles.taskMeta}>{KIND_LABELS[t.kind]}</p>
                </td>
                <td data-label="Habitación">
                  <RoomMarker
                    code={t.roomId ? (roomCode.get(t.roomId) ?? "Sin verificar") : null}
                  />
                </td>
                <td data-label="Fecha prevista">
                  {t.dueDate ? formatLocalDate(t.dueDate) : "Sin fecha"}
                </td>
                <td data-label="Asignada a">
                  {t.assigneeMembershipId
                    ? (staffName.get(t.assigneeMembershipId) ?? "Sin verificar")
                    : "Sin asignar"}
                </td>
                <td data-label="Estado">
                  <StateLabel tone={t.status === "in_progress" ? "information" : "neutral"}>
                    {STATUS_LABELS[t.status]}
                  </StateLabel>
                  <p className="mt-2">
                    <Link className={styles.link} href={`/operaciones/tareas/${t.id}`}>
                      {t.status === "open" ? "Ver e iniciar" : "Ver y completar"} →
                    </Link>
                  </p>
                </td>
              </tr>
            ))}
          </tbody>
        </DataTableFrame>
      </section>
      <section className={styles.section} aria-labelledby="blocks-heading">
        <div className={styles.heading}>
          <h2 id="blocks-heading">Fuera de servicio vigente o próximo</h2>
          <Link href="/operaciones/bloqueos" className={styles.link}>
            Gestionar períodos →
          </Link>
        </div>
        {blocks.status !== "ok" ? (
          <Alert tone="error">{blocks.message}</Alert>
        ) : !blocks.data.length ? (
          <p className={styles.note}>Ninguna habitación fuera de servicio.</p>
        ) : (
          <ul className={styles.blocks}>
            {blocks.data.map((b) => (
              <li key={b.id}>
                <div className={styles.blockSummary}>
                  <RoomMarker code={b.roomCode} />
                  <span>
                    {formatLocalDate(b.arrival)} → {formatLocalDate(b.departure)}
                  </span>
                  <span>{b.reason}</span>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
