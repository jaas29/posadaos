import type { RoomReadiness, TaskKind, TaskStatus } from "@/modules/operations";

export const KIND_LABELS: Record<TaskKind, string> = {
  cleaning: "Limpieza",
  maintenance: "Mantenimiento",
};

export const STATUS_LABELS: Record<TaskStatus, string> = {
  open: "Pendiente",
  in_progress: "En curso",
  done: "Completada",
  cancelled: "Cancelada",
};

export const READINESS_LABELS: Record<RoomReadiness, string> = {
  clean: "Lista para el próximo huésped",
  dirty: "Pendiente de limpieza",
  unknown: "Sin confirmación",
  out_of_service: "Fuera de servicio",
};

export const EVENT_LABELS = {
  created: "Creada",
  assigned: "Asignada",
  started: "Iniciada",
  completed: "Completada",
  cancelled: "Cancelada",
  reopened: "Reabierta",
} as const;
