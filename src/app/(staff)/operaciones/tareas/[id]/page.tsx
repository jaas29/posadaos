import type { Metadata } from "next";
import Link from "next/link";
import { formatLocalDate } from "@/contracts/dates";
import { authorize } from "@/modules/access";
import { Alert } from "@/ui/alert";
import { RecordHeader, RoomMarker, StateLabel } from "@/ui/workspace";
import styles from "../../operations.module.css";
import { buttonClass } from "@/ui/button";
import { TaskActionForm } from "../../_lib/forms";
import { OperationsDenied } from "../../_lib/guard";
import { EVENT_LABELS, KIND_LABELS, STATUS_LABELS } from "../../_lib/labels";
import { requireOperationsStaff } from "../../_lib/services";

export const metadata: Metadata = { title: "Tarea" };

const WHEN = new Intl.DateTimeFormat("es-CR", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "UTC",
});
const RESULTS: Record<string, string> = {
  creada: "Tarea creada.",
  assign: "Asignación guardada.",
  start: "Tarea iniciada.",
  complete: "Tarea completada.",
  cancel: "Tarea cancelada.",
  reopen: "Tarea reabierta.",
  repetida: "Esta solicitud ya se había guardado; no se aplicó dos veces.",
};

export default async function TaskPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ resultado?: string }>;
}) {
  const [{ id }, { resultado }] = await Promise.all([params, searchParams]);
  const { actor, operations, loadRooms } = await requireOperationsStaff();
  if (!authorize(actor, "operations.manage")) return <OperationsDenied actor={actor} />;
  const [task, staff, rooms] = await Promise.all([
    operations.getTask(id),
    operations.listStaff(),
    loadRooms(),
  ]);
  if (task.status !== "ok") {
    return (
      <div className="max-w-3xl space-y-4">
        <Alert tone="error" title="Tarea no disponible">
          {task.message}
        </Alert>
        <Link href="/operaciones" className={buttonClass("secondary")}>
          Volver a operaciones
        </Link>
      </div>
    );
  }
  const t = task.data;
  const staffList = staff.status === "ok" ? staff.data : [];
  const name = (membershipId: string | null) =>
    membershipId
      ? (staffList.find((s) => s.membershipId === membershipId)?.displayName ?? "—")
      : "Sin asignar";
  const room = rooms?.find((r) => r.id === t.roomId);
  const key = () => crypto.randomUUID();
  const active = t.status === "open" || t.status === "in_progress";

  return (
    <div className="space-y-6">
      {resultado && RESULTS[resultado] ? (
        <Alert tone={resultado === "repetida" ? "info" : "success"}>
          <span data-testid="task-result">{RESULTS[resultado]}</span>
        </Alert>
      ) : null}
      <div data-testid="task-title">
        <RecordHeader
          title={t.title}
          eyebrow={KIND_LABELS[t.kind]}
          back={{ href: "/operaciones", label: "Operaciones" }}
          description={
            <span>
              {t.dueDate ? `Para el ${formatLocalDate(t.dueDate)}` : "Sin fecha prevista"} ·
              asignada a <span data-testid="task-assignee">{name(t.assigneeMembershipId)}</span> ·
              revisión {t.revision}
            </span>
          }
          identity={
            room ? (
              <Link href={`/operaciones/habitaciones/${room.id}`}>
                <RoomMarker code={room.code} />
              </Link>
            ) : (
              <RoomMarker code={t.roomId ? "Sin verificar" : null} />
            )
          }
          status={
            <StateLabel
              tone={
                t.status === "done"
                  ? "positive"
                  : t.status === "in_progress"
                    ? "information"
                    : "neutral"
              }
            >
              <span data-testid="task-status">{STATUS_LABELS[t.status]}</span>
            </StateLabel>
          }
        />
      </div>
      {staff.status !== "ok" ? (
        <Alert tone="info">
          No se pudo cargar el personal: {staff.message}. Las asignaciones no están verificadas.
        </Alert>
      ) : null}
      {!rooms ? (
        <Alert tone="error">
          No se pudieron cargar las habitaciones. La habitación de esta tarea no está verificada.
        </Alert>
      ) : t.roomId && !room ? (
        <Alert tone="error">La habitación vinculada no está disponible en este hotel.</Alert>
      ) : null}
      {t.details ? (
        <section className={styles.surface}>
          <p className="whitespace-pre-wrap">{t.details}</p>
        </section>
      ) : null}

      <section className={styles.surface} aria-label="Acciones de la tarea">
        <h2>Avanzar tarea</h2>
        <p className={styles.note}>
          El estado de la tarea y la preparación de la habitación se registran por separado.
        </p>
        {active ? (
          <>
            {t.status === "open" ? (
              <TaskActionForm
                taskId={t.id}
                revision={t.revision}
                action="start"
                label="Iniciar"
                idempotencyKey={key()}
              />
            ) : null}
            <TaskActionForm
              taskId={t.id}
              revision={t.revision}
              action="complete"
              label="Marcar completada"
              idempotencyKey={key()}
            />
            <h2 className="mt-6">Asignación</h2>
            <TaskActionForm
              taskId={t.id}
              revision={t.revision}
              action="assign"
              label="Guardar asignación"
              idempotencyKey={key()}
              staff={staffList}
              currentAssignee={t.assigneeMembershipId}
            />
            <h2 className="mt-6">Cancelar tarea</h2>
            <TaskActionForm
              taskId={t.id}
              revision={t.revision}
              action="cancel"
              label="Cancelar tarea"
              idempotencyKey={key()}
              needsReason
            />
          </>
        ) : (
          <TaskActionForm
            taskId={t.id}
            revision={t.revision}
            action="reopen"
            label="Reabrir"
            idempotencyKey={key()}
            needsReason
          />
        )}
        {t.kind === "cleaning" && t.status === "done" && room ? (
          <p className="text-sm text-stone-700" data-testid="readiness-hint">
            La tarea está completada, pero la habitación {room.code} no queda lista automáticamente.{" "}
            <Link
              href={`/operaciones/habitaciones/${room.id}`}
              className="text-brand-700 underline"
            >
              Registrar si la habitación está lista
            </Link>
          </p>
        ) : null}
      </section>

      <section className={styles.surface}>
        <h2 className="font-semibold">Historial</h2>
        <ol className={styles.history} data-testid="task-history">
          {t.events.map((e, i) => (
            <li key={i} data-action={e.action}>
              <span className="font-medium">{EVENT_LABELS[e.action]}</span> ·{" "}
              {WHEN.format(new Date(e.occurredAt))}
              {e.fromStatus
                ? ` · ${STATUS_LABELS[e.fromStatus]} → ${STATUS_LABELS[e.toStatus]}`
                : ` · ${STATUS_LABELS[e.toStatus]}`}
              {e.action === "assigned" || e.action === "created"
                ? ` · asignada a ${name(e.assigneeMembershipId)}`
                : ""}
              {e.reason ? ` · motivo: ${e.reason}` : ""}
            </li>
          ))}
        </ol>
        <p className="mt-2 text-xs text-stone-500">Horas mostradas en UTC; se guardan en UTC.</p>
      </section>
      <Link href="/operaciones" className={buttonClass("secondary")}>
        Volver a operaciones
      </Link>
    </div>
  );
}
