// Stable metric identifiers and their Spanish definitions. The same text is mirrored in
// docs/REPORTS.md; the P18 assistant reads it through explainMetric to explain figures
// that were calculated here, never to invent them.

export const METRIC_IDS = [
  "room_nights_available",
  "room_nights_blocked",
  "room_nights_sold",
  "occupancy",
  "room_revenue",
  "adr",
  "revpar",
  "unpriced_room_nights",
  "pending_room_nights",
  "arrivals",
  "departures",
  "in_house",
  "reservations_by_source",
  "cancellations",
  "no_shows",
  "same_day_cancellations",
  "cash_receipts",
  "posted_charges",
  "folio_balances",
  "housekeeping_readiness",
  "open_tasks",
] as const;

export type MetricId = (typeof METRIC_IDS)[number];

export interface MetricDefinition {
  id: MetricId;
  label: string;
  definition: string;
  unit: "noches" | "porcentaje" | "moneda" | "reservas" | "habitaciones" | "tareas";
}

const D: Record<MetricId, Omit<MetricDefinition, "id">> = {
  room_nights_available: {
    label: "Noches-habitación disponibles",
    unit: "noches",
    definition:
      "Suma, por cada noche local del rango [desde, hasta), de las habitaciones activas menos las habitaciones activas distintas con un bloqueo fuera de servicio que cubre esa noche. Un bloqueo cuenta para la noche N si N está en [inicio, fin) y no se liberó, o se liberó en una fecha local posterior a N.",
  },
  room_nights_blocked: {
    label: "Noches-habitación bloqueadas",
    unit: "noches",
    definition:
      "Suma, por noche del rango, de las habitaciones activas distintas fuera de servicio esa noche (misma regla de bloqueo que la disponibilidad). Se excluyen del denominador de ocupación.",
  },
  room_nights_sold: {
    label: "Noches-habitación vendidas",
    unit: "noches",
    definition:
      "Cantidad de pares (estadía, noche) con la noche dentro del rango, para reservas confirmadas, en casa o con salida registrada. Cada habitación de una reserva multi-habitación cuenta por separado. Las estadías usan [llegada, salida): la noche de salida no cuenta. Pendientes, canceladas y no-show no cuentan.",
  },
  occupancy: {
    label: "Ocupación",
    unit: "porcentaje",
    definition:
      "Noches-habitación vendidas ÷ noches-habitación disponibles, en centésimas de punto porcentual redondeadas a la mitad hacia arriba. Sin disponibilidad se muestra «sin disponibilidad», nunca 0 %.",
  },
  room_revenue: {
    label: "Ingreso de habitación",
    unit: "moneda",
    definition:
      "Por moneda: suma de la tarifa nocturna de habitación aceptada (room_minor del último precio aceptado de la estadía) para cada noche vendida dentro del rango. Incluye cargos marcados como incluidos en la tarifa; excluye cargos agregados, cargos por estadía, tours y cualquier asiento del folio. Una estadía sin precio aceptado que cubra exactamente sus noches no aporta ingreso y se cuenta como «sin precio». Nunca se suman monedas distintas.",
  },
  adr: {
    label: "Tarifa promedio diaria (ADR)",
    unit: "moneda",
    definition:
      "Por moneda: ingreso de habitación ÷ noches vendidas con precio en esa moneda, redondeado a la unidad menor (mitad lejos de cero). Las noches sin precio no entran en el denominador.",
  },
  revpar: {
    label: "Ingreso por habitación disponible (RevPAR)",
    unit: "moneda",
    definition:
      "Por moneda: ingreso de habitación en esa moneda ÷ todas las noches-habitación disponibles del rango, redondeado a la unidad menor (mitad lejos de cero). Con varias monedas, cada RevPAR usa el mismo denominador y no se suman entre sí.",
  },
  unpriced_room_nights: {
    label: "Noches vendidas sin precio aceptado",
    unit: "noches",
    definition:
      "Noches vendidas del rango cuya estadía no tiene un precio aceptado que cubra exactamente sus noches. Se informan aparte; no se inventa una tarifa.",
  },
  pending_room_nights: {
    label: "Noches en reservas pendientes",
    unit: "noches",
    definition:
      "Noches del rango de reservas pendientes con retención vigente. Informativo: no cuentan como vendidas.",
  },
  arrivals: {
    label: "Llegadas",
    unit: "reservas",
    definition:
      "Para la fecha operativa: reservas vendidas con al menos una habitación cuya llegada es esa fecha, y la cantidad de habitaciones que llegan.",
  },
  departures: {
    label: "Salidas",
    unit: "reservas",
    definition:
      "Para la fecha operativa: reservas vendidas con al menos una habitación cuya salida es esa fecha, y la cantidad de habitaciones que salen.",
  },
  in_house: {
    label: "En casa",
    unit: "reservas",
    definition:
      "Para la fecha operativa D: reservas vendidas con una habitación tal que llegada ≤ D < salida (duermen la noche D).",
  },
  reservations_by_source: {
    label: "Reservas por origen",
    unit: "reservas",
    definition:
      "Por origen registrado (directa, teléfono, correo, sin reserva previa, Booking.com, Expedia, importación, otra): reservas vendidas con noches en el rango, sus noches vendidas y su ingreso de habitación por moneda; además canceladas y no-show según la regla de cancelaciones.",
  },
  cancellations: {
    label: "Cancelaciones",
    unit: "reservas",
    definition:
      "Reservas en estado cancelada cuya primera llegada está en el rango. La fecha de cancelación es la fecha local del primer evento de auditoría de cancelación o de vencimiento de retención. Noches perdidas = noches de esas reservas dentro del rango.",
  },
  no_shows: {
    label: "No-show",
    unit: "reservas",
    definition: "Reservas en estado no se presentó cuya primera llegada está en el rango.",
  },
  same_day_cancellations: {
    label: "Cancelaciones el día de llegada",
    unit: "reservas",
    definition:
      "Cancelaciones cuya fecha local de cancelación es igual a la fecha de llegada. Aportan cero noches vendidas.",
  },
  cash_receipts: {
    label: "Cobros y reembolsos",
    unit: "moneda",
    definition:
      "Por moneda y por fecha local de la transacción en el rango: cobros recibidos (pagos, en positivo), reversiones de cobros, reembolsos, reversiones de reembolsos, y caja neta = cobros − reversiones de cobros − reembolsos + reversiones de reembolsos. Es base de caja: no es ingreso devengado.",
  },
  posted_charges: {
    label: "Cargos registrados",
    unit: "moneda",
    definition:
      "Por moneda y fecha local de la transacción: cargos, impuestos y ajustes del folio, netos de sus reversiones. Los cargos e impuestos de reservas canceladas o no-show se muestran además como categoría aparte.",
  },
  folio_balances: {
    label: "Saldos de folio",
    unit: "moneda",
    definition:
      "Saldo actual por moneda (suma de todos los asientos del folio, positivo = el huésped debe, negativo = crédito) de las reservas (en cualquier estado) con al menos una noche en el rango. Una reserva sin folio o con evidencia importada sin conciliar tiene saldo «desconocido»: no se cuenta como cero ni se suma.",
  },
  housekeeping_readiness: {
    label: "Estado de habitaciones",
    unit: "habitaciones",
    definition:
      "Para la fecha operativa, la preparación de cada habitación activa según el módulo de operaciones: lista, por limpiar, desconocida o fuera de servicio.",
  },
  open_tasks: {
    label: "Tareas abiertas",
    unit: "tareas",
    definition:
      "Tareas de limpieza y mantenimiento pendientes o en curso; atrasadas = fecha prevista anterior a la fecha operativa.",
  },
};

export const METRIC_DEFINITIONS: readonly MetricDefinition[] = METRIC_IDS.map((id) => ({
  id,
  ...D[id],
}));

export function getMetricDefinition(id: MetricId): MetricDefinition {
  return { id, ...D[id] };
}

export function isMetricId(value: string): value is MetricId {
  return (METRIC_IDS as readonly string[]).includes(value);
}
