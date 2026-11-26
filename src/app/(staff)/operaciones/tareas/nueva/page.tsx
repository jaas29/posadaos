import type { Metadata } from "next";
import { authorize } from "@/modules/access";
import { PageHeader } from "@/ui/workspace";
import styles from "../../operations.module.css";
import { Alert } from "@/ui/alert";
import { taskPrefill } from "../../../_lib/proposal-prefill";
import { CreateTaskForm } from "../../_lib/forms";
import { OperationsDenied } from "../../_lib/guard";
import { requireOperationsStaff } from "../../_lib/services";

export const metadata: Metadata = { title: "Nueva tarea" };

export default async function NewTaskPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { actor, operations, loadRooms } = await requireOperationsStaff();
  if (!authorize(actor, "operations.manage")) return <OperationsDenied actor={actor} />;
  const query = await searchParams;
  const [rooms, staff] = await Promise.all([loadRooms(), operations.listStaff()]);
  if (!rooms)
    return <Alert tone="error">No se pudieron cargar las habitaciones. Intente de nuevo.</Alert>;
  const prefill = taskPrefill(query, rooms);
  return (
    <div className="max-w-5xl space-y-4">
      <PageHeader
        title="Nueva tarea"
        eyebrow="OPERACIONES"
        back={{ href: "/operaciones", label: "Operaciones" }}
        description={`${actor.property.name} · Revise habitación, tipo y fecha antes de crear la tarea.`}
      />
      <p className={styles.note}>
        Los datos propuestos son editables. Abrir este formulario no crea ninguna tarea.
      </p>
      {staff.status !== "ok" ? (
        <Alert tone="info">
          No se pudo cargar el personal ({staff.message}). Puede crear la tarea sin asignar.
        </Alert>
      ) : null}
      <CreateTaskForm
        idempotencyKey={crypto.randomUUID()}
        rooms={rooms}
        staff={staff.status === "ok" ? staff.data : []}
        defaultRoomId={prefill.roomId}
        defaultKind={prefill.kind}
        defaultTitle={prefill.title}
        defaultDueDate={prefill.dueDate}
      />
    </div>
  );
}
