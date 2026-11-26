"use client";

import { useState } from "react";
import { Button } from "@/ui/button";
import { Field, Input, Select, Textarea } from "@/ui/field";
import { useWorkspaceForm } from "../../reservas/_lib/use-workspace-form";
import {
  blockAction,
  createTaskAction,
  readinessAction,
  releaseBlockAction,
  taskAction,
} from "./actions";
import type { OpsFormState } from "./form-state";
import { OpsAlert } from "./ops-alert";
import { FormActions } from "@/ui/workspace";
import styles from "../operations.module.css";
import type { RoomOption } from "./services";

type Action = (prev: OpsFormState, formData: FormData) => Promise<OpsFormState>;

function useOpsForm(action: Action) {
  // The shared hook is typed for the reservation form state; the shapes are compatible.
  return useWorkspaceForm(action as never, { status: "idle" }) as unknown as {
    state: OpsFormState;
    formAction: (formData: FormData) => void;
    pending: boolean;
    onSubmit: (event: React.FormEvent<HTMLFormElement>) => void;
  };
}

const errorFor = (state: OpsFormState, name: string) =>
  state.field === name ? state.message : undefined;

export function CreateTaskForm({
  idempotencyKey,
  rooms,
  staff,
  defaultRoomId,
  defaultKind,
  defaultTitle,
  defaultDueDate,
}: {
  idempotencyKey: string;
  rooms: RoomOption[];
  staff: { membershipId: string; displayName: string }[];
  defaultRoomId?: string;
  defaultKind?: "cleaning" | "maintenance";
  defaultTitle?: string;
  defaultDueDate?: string;
}) {
  const { state, formAction, pending, onSubmit } = useOpsForm(createTaskAction);
  const v = state.values;
  return (
    <form action={formAction} onSubmit={onSubmit} className={styles.formSurface}>
      <input type="hidden" name="idempotencyKey" value={state.idempotencyKey ?? idempotencyKey} />
      <OpsAlert state={state} />
      <fieldset className={styles.formGrid}>
        <legend className="px-1 text-sm font-semibold">Tarea</legend>
        <Field label="Tipo" htmlFor="kind" error={errorFor(state, "kind")}>
          <Select id="kind" name="kind" defaultValue={v?.kind ?? defaultKind ?? "cleaning"}>
            <option value="cleaning">Limpieza</option>
            <option value="maintenance">Mantenimiento</option>
          </Select>
        </Field>
        <Field
          label="Habitación"
          htmlFor="roomId"
          hint="Obligatoria para limpieza."
          error={errorFor(state, "roomId")}
        >
          <Select id="roomId" name="roomId" defaultValue={v?.roomId ?? defaultRoomId ?? ""}>
            <option value="">Sin habitación (áreas comunes)</option>
            {rooms.map((r) => (
              <option key={r.id} value={r.id}>
                {r.code} · {r.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Fecha prevista" htmlFor="dueDate" error={errorFor(state, "dueDate")}>
          <Input
            id="dueDate"
            name="dueDate"
            type="date"
            defaultValue={v?.dueDate ?? defaultDueDate}
          />
        </Field>
        <div className={styles.full}>
          <Field label="Título" htmlFor="title" error={errorFor(state, "title")}>
            <Input
              id="title"
              name="title"
              required
              maxLength={200}
              defaultValue={v?.title ?? defaultTitle}
            />
          </Field>
        </div>
        <Field
          label="Asignar a"
          htmlFor="assigneeMembershipId"
          error={errorFor(state, "assigneeMembershipId")}
        >
          <Select
            id="assigneeMembershipId"
            name="assigneeMembershipId"
            defaultValue={v?.assigneeMembershipId ?? ""}
          >
            <option value="">Sin asignar</option>
            {staff.map((s) => (
              <option key={s.membershipId} value={s.membershipId}>
                {s.displayName}
              </option>
            ))}
          </Select>
        </Field>
        <div className={styles.full}>
          <Field label="Detalle" htmlFor="details" error={errorFor(state, "details")}>
            <Textarea
              id="details"
              name="details"
              rows={3}
              maxLength={4000}
              defaultValue={v?.details}
            />
          </Field>
        </div>
      </fieldset>
      <p className="text-xs text-stone-500">
        Revise las tareas existentes para evitar duplicados. Una tarea de mantenimiento no bloquea
        la habitación. Para sacarla de la venta use «Fuera de servicio».
      </p>
      <FormActions pending={pending} submitLabel="Crear tarea" cancel={{ href: "/operaciones" }} />
    </form>
  );
}

export function TaskActionForm({
  taskId,
  revision,
  action,
  label,
  idempotencyKey,
  needsReason,
  staff,
  currentAssignee,
}: {
  taskId: string;
  revision: number;
  action: "assign" | "start" | "complete" | "cancel" | "reopen";
  label: string;
  idempotencyKey: string;
  needsReason?: boolean;
  staff?: { membershipId: string; displayName: string }[];
  currentAssignee?: string | null;
}) {
  const { state, formAction, pending, onSubmit } = useOpsForm(taskAction);
  return (
    <form
      action={formAction}
      onSubmit={onSubmit}
      className={styles.action}
      data-testid={`task-action-${action}`}
    >
      <input type="hidden" name="taskId" value={taskId} />
      <input type="hidden" name="expectedRevision" value={revision} />
      <input type="hidden" name="action" value={action} />
      <input type="hidden" name="idempotencyKey" value={state.idempotencyKey ?? idempotencyKey} />
      {staff ? (
        <label className="text-xs">
          <span className="block text-stone-600">Persona</span>
          <Select
            id={`task-${action}-assignee`}
            name="assigneeMembershipId"
            defaultValue={state.values?.assigneeMembershipId ?? currentAssignee ?? ""}
            className="w-full"
            aria-label="Persona asignada"
            aria-invalid={Boolean(errorFor(state, "assigneeMembershipId"))}
            aria-describedby={
              errorFor(state, "assigneeMembershipId") ? `task-${action}-assignee-error` : undefined
            }
          >
            <option value="">Sin asignar</option>
            {currentAssignee && !staff.some((person) => person.membershipId === currentAssignee) ? (
              <option value={currentAssignee}>Asignación actual sin verificar</option>
            ) : null}
            {staff.map((s) => (
              <option key={s.membershipId} value={s.membershipId}>
                {s.displayName}
              </option>
            ))}
          </Select>
          {errorFor(state, "assigneeMembershipId") ? (
            <span id={`task-${action}-assignee-error`} className="text-critical">
              {state.message}
            </span>
          ) : null}
        </label>
      ) : null}
      {needsReason ? (
        <label className="text-xs">
          <span className="block text-stone-600">Motivo</span>
          <Input
            id={`task-${action}-reason`}
            name="reason"
            required
            maxLength={1000}
            className="w-full"
            aria-label={`Motivo: ${label}`}
            defaultValue={state.values?.reason}
            aria-invalid={Boolean(errorFor(state, "reason"))}
            aria-describedby={errorFor(state, "reason") ? `task-${action}-reason-error` : undefined}
          />
          {errorFor(state, "reason") ? (
            <span id={`task-${action}-reason-error`} className="text-critical">
              {state.message}
            </span>
          ) : null}
        </label>
      ) : null}
      <Button
        type="submit"
        variant={action === "complete" || action === "start" ? "primary" : "secondary"}
        disabled={pending}
      >
        {pending ? "Guardando…" : label}
      </Button>
      <div className="w-full">
        <OpsAlert
          state={state}
          fields={{
            reason: `task-${action}-reason`,
            assigneeMembershipId: `task-${action}-assignee`,
          }}
        />
      </div>
    </form>
  );
}

export function ReadinessForm({
  roomId,
  roomCode,
  idempotencyKey,
  tasks,
}: {
  roomId: string;
  roomCode: string;
  idempotencyKey: string;
  tasks: { id: string; title: string }[];
}) {
  const { state, formAction, pending, onSubmit } = useOpsForm(readinessAction);
  const [stateValue, setStateValue] = useState(state.values?.state ?? "clean");
  return (
    <form
      action={formAction}
      onSubmit={onSubmit}
      className="space-y-3"
      data-testid="readiness-form"
    >
      <input type="hidden" name="roomId" value={roomId} />
      <input type="hidden" name="idempotencyKey" value={state.idempotencyKey ?? idempotencyKey} />
      <OpsAlert state={state} fields={{ reason: "readiness-reason", taskId: "readiness-task" }} />
      <fieldset className="space-y-2 text-sm">
        <legend className="font-medium">Decisión sobre la habitación {roomCode}</legend>
        <label className="flex min-h-11 items-center gap-2">
          <input
            type="radio"
            name="state"
            value="clean"
            checked={stateValue === "clean"}
            onChange={() => setStateValue("clean")}
          />
          Lista para el próximo huésped (verificada)
        </label>
        <label className="flex min-h-11 items-center gap-2">
          <input
            type="radio"
            name="state"
            value="dirty"
            checked={stateValue === "dirty"}
            onChange={() => setStateValue("dirty")}
          />
          Pendiente de limpieza
        </label>
      </fieldset>
      {tasks.length ? (
        <Field label="Tarea relacionada (opcional)" htmlFor="readiness-task">
          <Select id="readiness-task" name="taskId" defaultValue={state.values?.taskId ?? ""}>
            <option value="">Ninguna</option>
            {tasks.map((t) => (
              <option key={t.id} value={t.id}>
                {t.title}
              </option>
            ))}
          </Select>
        </Field>
      ) : null}
      <Field
        label="Verificación o motivo"
        htmlFor="readiness-reason"
        hint="Obligatorio. Queda registrado con su usuario y la hora."
        error={errorFor(state, "reason")}
      >
        <Textarea
          id="readiness-reason"
          name="reason"
          rows={2}
          required
          maxLength={1000}
          defaultValue={state.values?.reason}
        />
      </Field>
      <Button type="submit" disabled={pending}>
        {pending ? "Guardando…" : "Registrar estado de la habitación"}
      </Button>
    </form>
  );
}

export function BlockForm({
  idempotencyKey,
  rooms,
  defaultArrival,
}: {
  idempotencyKey: string;
  rooms: RoomOption[];
  defaultArrival: string;
}) {
  const { state, formAction, pending, onSubmit } = useOpsForm(blockAction);
  const v = state.values;
  return (
    <form action={formAction} onSubmit={onSubmit} className="space-y-3" data-testid="block-form">
      <input type="hidden" name="idempotencyKey" value={state.idempotencyKey ?? idempotencyKey} />
      <OpsAlert
        state={state}
        fields={{
          roomId: "block-room",
          arrival: "block-arrival",
          departure: "block-departure",
          reason: "block-reason",
        }}
      />
      <div className={styles.formGrid}>
        <Field label="Habitación" htmlFor="block-room" error={errorFor(state, "roomId")}>
          <Select id="block-room" name="roomId" required defaultValue={v?.roomId ?? ""}>
            <option value="">Seleccione…</option>
            {rooms.map((r) => (
              <option key={r.id} value={r.id}>
                {r.code} · {r.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label="Desde (primera noche)"
          htmlFor="block-arrival"
          error={errorFor(state, "arrival")}
        >
          <Input
            id="block-arrival"
            name="arrival"
            type="date"
            required
            defaultValue={v?.arrival ?? defaultArrival}
          />
        </Field>
        <Field
          label="Hasta (día en que vuelve a estar disponible)"
          htmlFor="block-departure"
          error={errorFor(state, "departure")}
        >
          <Input
            id="block-departure"
            name="departure"
            type="date"
            required
            defaultValue={v?.departure}
          />
        </Field>
        <Field label="Motivo" htmlFor="block-reason" error={errorFor(state, "reason")}>
          <Input
            id="block-reason"
            name="reason"
            required
            maxLength={1000}
            defaultValue={v?.reason}
          />
        </Field>
      </div>
      <FormActions pending={pending} submitLabel="Poner fuera de servicio" />
    </form>
  );
}

export function ReleaseBlockForm({
  blockId,
  idempotencyKey,
  label,
}: {
  blockId: string;
  idempotencyKey: string;
  label: string;
}) {
  const { state, formAction, pending, onSubmit } = useOpsForm(releaseBlockAction);
  return (
    <form action={formAction} onSubmit={onSubmit} className={styles.action}>
      <input type="hidden" name="blockId" value={blockId} />
      <input type="hidden" name="idempotencyKey" value={state.idempotencyKey ?? idempotencyKey} />
      <label className="text-xs">
        <span className="block text-stone-600">Motivo</span>
        <Input
          id={`release-${blockId}-reason`}
          name="reason"
          required
          maxLength={1000}
          className="w-full"
          aria-label={`Motivo: ${label}`}
          defaultValue={state.values?.reason}
        />
      </label>
      <Button type="submit" variant="secondary" disabled={pending}>
        {pending ? "Guardando…" : label}
      </Button>
      <div className="w-full">
        <OpsAlert state={state} fields={{ reason: `release-${blockId}-reason` }} />
      </div>
    </form>
  );
}
