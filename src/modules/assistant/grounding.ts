// Turns module read results into grounding facts. Every figure here comes from a module
// value (reservation detail, calendar availability, rate quote, finance summary) formatted by
// application code. Missing or failed reads become explicit unknown facts, never defaults.
import { formatLocalDate, nightsBetween, type LocalDate } from "@/contracts/dates";
import type { ReservationFinancialSummary } from "@/contracts/finance";
import {
  SOURCE_LABELS,
  STATUS_LABELS,
  type CalendarView,
  type ReservationDetail,
} from "@/contracts/reservations";
import type { OperationResult } from "@/contracts/result";
import type { RatePlan, StayQuote } from "@/modules/rates/types";
import { minorToDecimal } from "@/modules/rates/money-format";
import type { StayStatus } from "@/modules/reservations/stays";
import type { GroundingFact } from "./types";

const READINESS_LABELS: Record<string, string> = {
  clean: "limpia",
  dirty: "sucia (pendiente de limpieza)",
  unknown: "estado de limpieza desconocido",
  out_of_service: "fuera de servicio",
};

export function formatMoneyEs(amountMinor: string, currency: string): string {
  return new Intl.NumberFormat("es-CR", {
    style: "currency",
    currency,
    currencyDisplay: "code",
  }).format(minorToDecimal(amountMinor, currency) as unknown as number);
}

export function formatMoneyEn(amountMinor: string, currency: string): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    currencyDisplay: "code",
  }).format(minorToDecimal(amountMinor, currency) as unknown as number);
}

function date(value: LocalDate): string {
  return `${formatLocalDate(value)} (${value})`;
}

export function guestFacts(input: {
  fullName: string | null;
  stay: {
    code: string;
    status: string;
    arrival: LocalDate | null;
    departure: LocalDate | null;
  } | null;
}): GroundingFact[] {
  const facts: GroundingFact[] = [];
  if (input.fullName) {
    facts.push({
      id: "huesped:nombre",
      source: "guest",
      topic: "guest",
      label: "Huésped vinculado",
      value: input.fullName,
    });
  }
  if (input.stay) {
    const dates =
      input.stay.arrival && input.stay.departure
        ? `del ${date(input.stay.arrival)} al ${date(input.stay.departure)}`
        : "sin fechas activas";
    const datesEn =
      input.stay.arrival && input.stay.departure
        ? `from ${input.stay.arrival} to ${input.stay.departure}`
        : "with no active dates";
    facts.push({
      id: `reserva:${input.stay.code}`,
      source: "reservation",
      topic: "stay",
      label: "Estadía vinculada a la conversación",
      value: `Reserva ${input.stay.code}, ${STATUS_LABELS[input.stay.status as keyof typeof STATUS_LABELS] ?? input.stay.status}, ${dates}.`,
      valueEn: `Reservation ${input.stay.code} ${datesEn}.`,
    });
  }
  return facts;
}

export function reservationFacts(r: ReservationDetail): GroundingFact[] {
  const facts: GroundingFact[] = [
    {
      id: `reserva:${r.code}`,
      source: "reservation",
      topic: "stay",
      label: "Reserva",
      value: `Reserva ${r.code}: estado ${STATUS_LABELS[r.status]}, origen ${SOURCE_LABELS[r.source]}, huésped principal ${r.guest.fullName}, ${r.items.length} habitación(es).`,
    },
    {
      id: `reserva:${r.code}:contacto`,
      source: "reservation",
      topic: "guest",
      label: "Contacto del huésped",
      value:
        r.guest.email || r.guest.phone
          ? `Contacto registrado: ${[r.guest.email ? "correo" : null, r.guest.phone ? "teléfono" : null].filter(Boolean).join(" y ")}.`
          : "Desconocido: la reserva no tiene correo ni teléfono del huésped.",
      unknown: !r.guest.email && !r.guest.phone,
    },
  ];
  r.items.forEach((item, index) => {
    const segments = item.assignments ?? [];
    const assigned = segments.filter((s) => s.roomId !== null).length;
    const room = item.assignedRoom
      ? `habitación ${item.assignedRoom.code} asignada`
      : assigned > 0
        ? `${assigned} tramo(s) con habitación asignada y cambio de habitación`
        : "sin habitación física asignada";
    facts.push({
      id: `reserva:${r.code}:item${index + 1}`,
      source: "reservation",
      topic: "stay",
      label: `Habitación ${index + 1}`,
      value: `${item.roomTypeName}, llegada ${date(item.arrival)}, salida ${date(item.departure)}, ${item.nights} noche(s), ${item.adults} adulto(s)${item.children ? ` y ${item.children} niño(s)` : ""}, ${room}.`,
    });
  });
  return facts;
}

export function stayFacts(code: string, status: OperationResult<StayStatus>): GroundingFact[] {
  if (status.status !== "ok") {
    return [
      {
        id: `estadia:${code}:estado`,
        source: "stay",
        topic: "readiness",
        label: "Estado de la estadía",
        value:
          "Desconocido: no se pudo leer el estado de la estadía (habitaciones y entradas/salidas).",
        unknown: true,
      },
    ];
  }
  const s = status.data;
  const facts: GroundingFact[] = [];
  const rooms = s.rooms.filter((room) => room.roomId);
  facts.push({
    id: `estadia:${code}:limpieza`,
    source: "stay",
    topic: "readiness",
    label: `Limpieza para la noche ${s.night}`,
    value:
      rooms.length === 0
        ? "Sin habitaciones asignadas: el estado de limpieza no aplica todavía."
        : rooms
            .map((room) => `habitación asignada: ${READINESS_LABELS[room.readiness ?? "unknown"]}`)
            .join("; "),
    unknown: rooms.some((room) => !room.readiness || room.readiness === "unknown"),
  });
  if (s.unassignedItems > 0) {
    facts.push({
      id: `estadia:${code}:sin_asignar`,
      source: "stay",
      topic: "readiness",
      label: "Habitaciones sin asignar",
      value: `${s.unassignedItems} habitación(es) de la reserva sin asignar.`,
    });
  }
  for (const event of s.events) {
    facts.push({
      id: `estadia:${code}:${event.action}`,
      source: "stay",
      topic: "stay",
      label: event.action === "check_in" ? "Entrada registrada" : "Salida registrada",
      value: `${event.action === "check_in" ? "Entrada" : "Salida"} registrada el ${date(event.localDate)}.`,
    });
  }
  return facts;
}

/** Balance as calculated by the finance module; unknown unless a reconciled summary exists. */
export function financeFacts(
  code: string,
  summary: OperationResult<ReservationFinancialSummary> | null,
): GroundingFact[] {
  const unknown = (why: string): GroundingFact[] => [
    {
      id: `finanzas:${code}:saldo`,
      source: "finance",
      topic: "balance",
      label: "Saldo de la reserva",
      value: `Desconocido: ${why}.`,
      unknown: true,
    },
  ];
  if (!summary) return unknown("el módulo de finanzas no está integrado en esta instalación");
  if (summary.status !== "ok") return unknown("no se pudo leer el folio");
  if (summary.data.unreconciled !== false) {
    return unknown("hay datos importados sin conciliar");
  }
  if (summary.data.folios.length === 0) return unknown("la reserva no tiene folios");
  return summary.data.folios.map((folio) => {
    const minor = BigInt(folio.balanceMinor);
    const text =
      minor > 0n
        ? `Saldo pendiente del huésped: ${formatMoneyEs(folio.balanceMinor, folio.currency)}.`
        : minor < 0n
          ? `Crédito a favor del huésped: ${formatMoneyEs((-minor).toString(), folio.currency)}.`
          : `Saldo en ${folio.currency}: sin monto pendiente según el folio.`;
    return {
      id: `finanzas:${code}:${folio.currency}`,
      source: "finance" as const,
      topic: "balance",
      label: `Saldo (${folio.currency})`,
      value: text,
    };
  });
}

/** Availability per room type for [arrival, departure): the minimum sellable units over the nights. */
export function availabilityFacts(input: {
  calendar: CalendarView;
  arrival: LocalDate;
  departure: LocalDate;
  guests: number;
}): GroundingFact[] {
  const nights = nightsBetween(input.arrival, input.departure);
  const fitting = input.calendar.roomTypes.filter((type) => type.maxOccupancy >= input.guests);
  if (fitting.length === 0) {
    return [
      {
        id: `disponibilidad:${input.arrival}:${input.departure}:ocupacion`,
        source: "availability",
        topic: "availability",
        label: "Disponibilidad",
        value: `Ningún tipo de habitación admite ${input.guests} personas en una sola habitación; recepción puede proponer varias habitaciones.`,
        valueEn: `No single room type fits ${input.guests} guests; reception can suggest several rooms.`,
      },
    ];
  }
  return fitting.map((type) => {
    const counts = input.calendar.nights
      .filter((n) => n >= input.arrival && n < input.departure)
      .map((n) => type.availability[n] ?? 0);
    const available = counts.length ? Math.min(...counts) : 0;
    const id = `disponibilidad:${input.arrival}:${input.departure}:${type.code}`;
    const base = `${type.name} (máx. ${type.maxOccupancy} personas), del ${date(input.arrival)} al ${date(input.departure)} (${nights} noche(s))`;
    const baseEn = `${type.name} (max ${type.maxOccupancy} guests), ${input.arrival} to ${input.departure} (${nights} night(s))`;
    return {
      id,
      source: "availability" as const,
      topic: "availability",
      label: `Disponibilidad ${type.name}`,
      value:
        available > 0
          ? `${base}: ${available} disponible(s) ahora mismo según el inventario. No queda reservada hasta que recepción cree la reserva.`
          : `${base}: sin disponibilidad para esas fechas.`,
      valueEn:
        available > 0
          ? `${baseEn}: ${available} available right now. Not held until reception creates the booking.`
          : `${baseEn}: not available for those dates.`,
    };
  });
}

export function quoteFacts(input: {
  plan: RatePlan;
  roomTypeName: string;
  roomTypeCode: string;
  quote: OperationResult<StayQuote>;
}): GroundingFact {
  const id = `tarifa:${input.plan.code}:${input.roomTypeCode}${input.quote.status === "ok" ? `:${input.quote.data.arrival}:${input.quote.data.departure}` : ""}`;
  const label = `Precio ${input.roomTypeName} (${input.plan.name})`;
  const q = input.quote;
  if (q.status !== "ok") {
    return {
      id,
      source: "rate",
      topic: "price",
      label,
      value: `${input.roomTypeName}: precio desconocido (${q.message})`,
      unknown: true,
    };
  }
  const quote = q.data;
  if (quote.outcome === "restricted") {
    return {
      id,
      source: "rate",
      topic: "price",
      label,
      value: `${input.roomTypeName}: no se puede cotizar para esas fechas (${quote.violations.map((v) => v.message).join(" ")})`,
      valueEn:
        "Cannot be quoted for those dates because of a stay restriction; reception will advise.",
    };
  }
  if (quote.outcome === "pending_configuration") {
    return {
      id,
      source: "rate",
      topic: "price",
      label,
      value: `${input.roomTypeName}, plan "${input.plan.name}": precio desconocido (${quote.missing.map((m) => m.message).join(" ")})`,
      unknown: true,
    };
  }
  const guests = `${quote.adults} adulto(s)${quote.children ? ` y ${quote.children} niño(s)` : ""}`;
  const guestsEn = `${quote.adults} adult(s)${quote.children ? ` and ${quote.children} child(ren)` : ""}`;
  return {
    id,
    source: "rate",
    topic: "price",
    label,
    value: `${input.roomTypeName}: total calculado por el sistema ${formatMoneyEs(quote.total.amountMinor, quote.total.currency)} por ${quote.nights} noche(s) para ${guests}, impuestos y cargos según el plan "${input.plan.name}". Es una cotización informativa: el precio se revalida al crear la reserva.`,
    valueEn: `${input.roomTypeName}: system-calculated total ${formatMoneyEn(quote.total.amountMinor, quote.total.currency)} for ${quote.nights} night(s) for ${guestsEn}, taxes and fees as per the "${input.plan.name}" plan. Informational quote; the price is rechecked when the booking is made.`,
  };
}
