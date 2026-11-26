// CSV exports built from the same MetricReport the dashboard shows. Money columns carry
// the exact integer minor units plus a dot-decimal string derived from them by string
// arithmetic, and always an explicit currency column. RFC 4180 quoting, CRLF line ends.
import { SOURCE_LABELS, STATUS_LABELS } from "@/contracts/reservations";
import { addDays } from "@/contracts/dates";
import type { MetricReport } from "./calculate";
import { basisPointsToPercent, minorToDecimalString, scaleFor } from "./format";

export const EXPORT_KINDS = ["metricas", "reservas", "saldos"] as const;
export type ExportKind = (typeof EXPORT_KINDS)[number];

const NUMERIC = /^-?\d+(\.\d+)?$/;

/** Quotes when needed and neutralizes spreadsheet formulas in text cells. */
export function csvCell(value: string | number | null): string {
  if (value === null) return "";
  let text = String(value);
  if (!NUMERIC.test(text) && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export function toCsv(rows: (string | number | null)[][]): string {
  return rows.map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

/** Coverage travels with downloaded files, including an empty export's filename. */
function scopedCsv(report: MetricReport, rows: (string | number | null)[][]): string {
  return toCsv(
    rows.map((row, index) => [
      ...row,
      ...(index === 0
        ? ["cobertura", "fuente_inventario"]
        : ["registros_locales_sin_espejo_cloudbeds", report.inventorySource]),
    ]),
  );
}

function moneyCells(report: MetricReport, currency: string, minor: string | null) {
  const scales = new Map(Object.entries(report.scales));
  if (minor === null) return ["", ""];
  return [minor, minorToDecimalString(minor, scaleFor(currency, scales))];
}

export function metricsCsv(report: MetricReport): string {
  const header = ["seccion", "metrica", "moneda", "valor", "unidades_menores", "unidad"];
  const rows: (string | number | null)[][] = [header];
  const add = (
    section: string,
    metric: string,
    value: string | number,
    unit: string,
    currency = "",
    minor: string | null = null,
  ) => rows.push([section, metric, currency, value, minor, unit]);
  const money = (section: string, metric: string, currency: string, minor: string | null) => {
    const [m, decimal] = moneyCells(report, currency, minor);
    rows.push([section, metric, currency, minor === null ? "sin dato" : decimal!, m!, "moneda"]);
  };

  add("rango", "propiedad", report.property.name, "texto");
  add("rango", "desde", report.range.from, "fecha");
  add("rango", "hasta_inclusive", addDays(report.range.to, -1), "fecha");
  add("rango", "noches", report.range.nights, "noches");
  add("rango", "zona_horaria", report.property.timezone, "texto");
  const o = report.occupancy;
  add("ocupacion", "habitaciones_activas", o.activeRooms, "habitaciones");
  add("ocupacion", "noches_disponibles", o.availableRoomNights, "noches");
  add("ocupacion", "noches_bloqueadas", o.blockedRoomNights, "noches");
  add("ocupacion", "noches_vendidas", o.soldRoomNights, "noches");
  add(
    "ocupacion",
    "ocupacion",
    o.occupancyBasisPoints === null
      ? "sin disponibilidad"
      : basisPointsToPercent(o.occupancyBasisPoints),
    "porcentaje",
  );
  add("ocupacion", "noches_sin_precio", report.unpricedRoomNights, "noches");
  add("ocupacion", "noches_pendientes", report.pendingRoomNights, "noches");
  for (const r of report.revenue) {
    money("ingresos", "ingreso_habitacion", r.currency, r.roomRevenueMinor);
    add("ingresos", "noches_con_precio", r.pricedRoomNights, "noches", r.currency);
    money("ingresos", "adr", r.currency, r.adrMinor);
    money("ingresos", "revpar", r.currency, r.revparMinor);
  }
  for (const s of report.sources) {
    const label = SOURCE_LABELS[s.source];
    add("origen", `${label}: reservas`, s.reservations, "reservas");
    add("origen", `${label}: noches_vendidas`, s.roomNights, "noches");
    add("origen", `${label}: canceladas`, s.cancelled, "reservas");
    add("origen", `${label}: no_show`, s.noShow, "reservas");
    for (const r of s.revenue)
      money("origen", `${label}: ingreso_habitacion`, r.currency, r.amountMinor);
  }
  const c = report.cancellations;
  add("cancelaciones", "canceladas", c.cancelled, "reservas");
  add("cancelaciones", "no_show", c.noShow, "reservas");
  add("cancelaciones", "canceladas_dia_llegada", c.sameDay, "reservas");
  add("cancelaciones", "retenciones_vencidas", c.holdExpired, "reservas");
  add("cancelaciones", "noches_perdidas", c.lostRoomNights, "noches");
  for (const r of report.cash) {
    money("caja", "cargos", r.currency, r.chargesMinor);
    money("caja", "impuestos", r.currency, r.taxesMinor);
    money("caja", "ajustes", r.currency, r.adjustmentsMinor);
    money("caja", "cobros_recibidos", r.currency, r.paymentsReceivedMinor);
    money("caja", "cobros_revertidos", r.currency, r.paymentReversalsMinor);
    money("caja", "reembolsos", r.currency, r.refundsMinor);
    money("caja", "reembolsos_revertidos", r.currency, r.refundReversalsMinor);
    money("caja", "caja_neta", r.currency, r.netReceiptsMinor);
    money("caja", "cargos_cancelacion_no_show", r.currency, r.cancelledNoShowChargesMinor);
  }
  for (const b of report.balances.byCurrency) {
    money("saldos", "saldo_conocido", b.currency, b.balanceMinor);
  }
  add("saldos", "reservas_saldo_conocido", report.balances.knownReservations, "reservas");
  add("saldos", "reservas_saldo_desconocido", report.balances.unknown.length, "reservas");
  const op = report.operational;
  add("operacion", "fecha", op.date, "fecha");
  add("operacion", "llegadas_reservas", op.arrivals.reservations, "reservas");
  add("operacion", "llegadas_habitaciones", op.arrivals.rooms, "habitaciones");
  add("operacion", "salidas_reservas", op.departures.reservations, "reservas");
  add("operacion", "salidas_habitaciones", op.departures.rooms, "habitaciones");
  add("operacion", "en_casa_reservas", op.inHouse.reservations, "reservas");
  add("operacion", "en_casa_habitaciones", op.inHouse.rooms, "habitaciones");
  for (const [state, n] of Object.entries(op.housekeeping.counts)) {
    add("operacion", `habitaciones_${state}`, n, "habitaciones");
  }
  add("operacion", "tareas_limpieza_abiertas", op.openTasks.cleaning, "tareas");
  add("operacion", "tareas_mantenimiento_abiertas", op.openTasks.maintenance, "tareas");
  add("operacion", "tareas_atrasadas", op.openTasks.overdue, "tareas");
  return scopedCsv(report, rows);
}

export function reservationsCsv(report: MetricReport): string {
  const rows: (string | number | null)[][] = [
    [
      "codigo",
      "estado",
      "origen",
      "moneda_reserva",
      "llegada",
      "salida",
      "habitaciones",
      "noches_en_rango",
      "noches_con_precio",
      "moneda_ingreso",
      "ingreso_habitacion_minor",
      "ingreso_habitacion",
    ],
  ];
  for (const r of report.reservations) {
    const base = [
      r.code,
      STATUS_LABELS[r.status],
      SOURCE_LABELS[r.source],
      r.currency,
      r.arrival,
      r.departure,
      r.rooms,
      r.roomNightsInRange,
      r.pricedRoomNightsInRange,
    ];
    if (r.roomRevenueInRange.length === 0) rows.push([...base, "", "", ""]);
    for (const amount of r.roomRevenueInRange) {
      rows.push([
        ...base,
        amount.currency,
        ...moneyCells(report, amount.currency, amount.amountMinor),
      ]);
    }
  }
  return scopedCsv(report, rows);
}

export function balancesCsv(report: MetricReport): string {
  const rows: (string | number | null)[][] = [
    ["codigo", "estado_reserva", "estado_saldo", "moneda", "saldo_minor", "saldo"],
  ];
  for (const r of report.reservations) {
    if (r.balance.state === "unknown") {
      rows.push([r.code, STATUS_LABELS[r.status], "desconocido", "", "", ""]);
      continue;
    }
    for (const f of r.balance.folios) {
      rows.push([
        r.code,
        STATUS_LABELS[r.status],
        "conocido",
        f.currency,
        ...moneyCells(report, f.currency, f.amountMinor),
      ]);
    }
  }
  return scopedCsv(report, rows);
}

export function exportCsv(report: MetricReport, kind: ExportKind): string {
  if (kind === "reservas") return reservationsCsv(report);
  if (kind === "saldos") return balancesCsv(report);
  return metricsCsv(report);
}
