// Pure stay-quote engine: restrictions, occupancy and exact nightly pricing.
//
// Documented rules (all deterministic, none of them hotel policy):
// - Nights are property-local dates in [arrival, departure). The departure date is not a
//   priced night; only its closed-to-departure flag is read.
// - Extra guests: guests beyond includedOccupancy are charged adults first, then
//   children (children fill any included places adults leave free).
// - Percentage components apply to the nightly room amount only (no compounding on other
//   components) and are rounded half up per night and per component.
// - Included components are extracted from the room amount: fixed amounts first, then each
//   included percentage as round(remainder × bp ÷ (10000 + Σ included bp)).
// - fixed_per_stay components are added once per stay and cannot be "included".
// - Precedence: a blocking restriction on a configured night returns "restricted"; when
//   nothing blocks but configuration is missing, the quote is "pending_configuration".
//   A successful quote never contains a missing night or an unconfirmed tax/fee treatment.
import { eachNight, nightsBetween, type LocalDate } from "@/contracts/dates";
import { money, type Money } from "@/contracts/money";
import { parseNonNegativeMinor, percentOf, divRoundHalfUp } from "./rounding";
import type {
  ChargeComponent,
  ComponentAmount,
  MissingConfiguration,
  NightlyLine,
  NightRule,
  QuoteRequest,
  RatePlan,
  RestrictionViolation,
  RoomTypeCapacity,
  StayQuote,
} from "./types";

export const MAX_QUOTE_NIGHTS = 60;
const MAX_BASIS_POINTS = 10_000;

function formatDate(date: LocalDate): string {
  const [y, m, d] = date.split("-");
  return `${d}/${m}/${y}`;
}

/** Validates a plan's tax/fee definitions; returns problems instead of throwing. */
export function validateCharges(plan: RatePlan): MissingConfiguration[] {
  const problems: MissingConfiguration[] = [];
  const seen = new Set<string>();
  for (const charge of plan.charges) {
    const label = charge.label || charge.code;
    if (seen.has(charge.code)) {
      problems.push({
        code: "charge_invalid",
        date: null,
        message: `El componente «${label}» está duplicado en el plan.`,
      });
    }
    seen.add(charge.code);
    const calc = charge.calculation;
    if (calc.type === "percent_of_room") {
      if (
        !Number.isInteger(calc.basisPoints) ||
        calc.basisPoints < 0 ||
        calc.basisPoints > MAX_BASIS_POINTS
      ) {
        problems.push({
          code: "charge_invalid",
          date: null,
          message: `El porcentaje de «${label}» no es válido.`,
        });
      }
    } else {
      try {
        parseNonNegativeMinor(calc.amountMinor);
      } catch {
        problems.push({
          code: "charge_invalid",
          date: null,
          message: `El monto de «${label}» no es válido.`,
        });
      }
      if (calc.type === "fixed_per_stay" && charge.included) {
        problems.push({
          code: "charge_invalid",
          date: null,
          message: `«${label}» es un cargo por estadía y no puede estar incluido en la tarifa por noche.`,
        });
      }
    }
  }
  return problems;
}

/** Evaluates restrictions and occupancy. Rules are keyed by date (stay nights + departure). */
export function evaluateRestrictions(
  plan: RatePlan,
  roomType: RoomTypeCapacity,
  request: QuoteRequest,
  rules: ReadonlyMap<LocalDate, NightRule>,
): RestrictionViolation[] {
  const violations: RestrictionViolation[] = [];
  const nights = eachNight(request.arrival, request.departure);
  const length = nights.length;
  const occupants = request.adults + request.children;

  if (occupants > roomType.maxOccupancy) {
    violations.push({
      code: "occupancy_room_type",
      date: null,
      limit: roomType.maxOccupancy,
      message: `«${roomType.name}» admite como máximo ${roomType.maxOccupancy} huéspedes; se solicitaron ${occupants}.`,
    });
  }

  const arrivalRule = rules.get(request.arrival);
  if (arrivalRule?.closedToArrival) {
    violations.push({
      code: "closed_to_arrival",
      date: request.arrival,
      message: `No se permiten llegadas el ${formatDate(request.arrival)} (cerrado a la llegada).`,
    });
  }

  const departureRule = rules.get(request.departure);
  if (departureRule?.closedToDeparture) {
    violations.push({
      code: "closed_to_departure",
      date: request.departure,
      message: `No se permiten salidas el ${formatDate(request.departure)} (cerrado a la salida).`,
    });
  }

  const lengthRules =
    plan.stayLengthBasis === "arrival_night"
      ? arrivalRule
        ? [arrivalRule]
        : []
      : nights.flatMap((night) => {
          const rule = rules.get(night);
          return rule ? [rule] : [];
        });

  for (const night of nights) {
    const rule = rules.get(night);
    if (!rule) continue;
    if (rule.stopSell) {
      violations.push({
        code: "stop_sell",
        date: night,
        message: `La noche del ${formatDate(night)} está cerrada a la venta.`,
      });
    }
    if (rule.maxOccupancy !== null && occupants > rule.maxOccupancy) {
      violations.push({
        code: "occupancy_rule",
        date: night,
        limit: rule.maxOccupancy,
        message: `La regla de la noche del ${formatDate(night)} admite como máximo ${rule.maxOccupancy} huéspedes.`,
      });
    }
  }

  for (const rule of lengthRules) {
    if (rule.minStay !== null && length < rule.minStay) {
      violations.push({
        code: "min_stay",
        date: rule.date,
        limit: rule.minStay,
        message: `La regla del ${formatDate(rule.date)} exige una estadía mínima de ${rule.minStay} noches; se solicitaron ${length}.`,
      });
    }
    if (rule.maxStay !== null && length > rule.maxStay) {
      violations.push({
        code: "max_stay",
        date: rule.date,
        limit: rule.maxStay,
        message: `La regla del ${formatDate(rule.date)} permite una estadía máxima de ${rule.maxStay} noches; se solicitaron ${length}.`,
      });
    }
  }

  return violations;
}

function componentAmount(charge: ChargeComponent, amount: bigint, currency: string) {
  return {
    code: charge.code,
    label: charge.label,
    kind: charge.kind,
    included: charge.included,
    amount: money(amount, currency),
  } satisfies ComponentAmount;
}

type NightPrice = { line: NightlyLine } | { problem: MissingConfiguration };

function priceNight(plan: RatePlan, rule: NightRule, adults: number, children: number): NightPrice {
  const currency = plan.currency;
  const base = parseNonNegativeMinor(rule.amountMinor ?? "");
  const extraAdults = Math.max(0, adults - rule.includedOccupancy);
  const freeAfterAdults = Math.max(0, rule.includedOccupancy - adults);
  const extraChildren = Math.max(0, children - freeAfterAdults);
  const room =
    base +
    BigInt(extraAdults) * parseNonNegativeMinor(rule.extraAdultMinor) +
    BigInt(extraChildren) * parseNonNegativeMinor(rule.extraChildMinor);
  const occupants = BigInt(adults + children);

  const components: ComponentAmount[] = [];
  let includedFixed = 0n;
  for (const charge of plan.charges) {
    if (!charge.included) continue;
    const calc = charge.calculation;
    if (calc.type === "fixed_per_night" || calc.type === "fixed_per_person_night") {
      const per = parseNonNegativeMinor(calc.amountMinor);
      const amount = calc.type === "fixed_per_night" ? per : per * occupants;
      includedFixed += amount;
      components.push(componentAmount(charge, amount, currency));
    }
  }
  if (includedFixed > room) {
    return {
      problem: {
        code: "included_exceeds_rate",
        date: rule.date,
        message: `Los cargos incluidos superan la tarifa de la noche del ${formatDate(rule.date)}.`,
      },
    };
  }
  const remainder = room - includedFixed;
  const includedPercents = plan.charges.filter(
    (charge) => charge.included && charge.calculation.type === "percent_of_room",
  );
  const includedBasisPoints = includedPercents.reduce(
    (sum, charge) =>
      sum +
      BigInt(charge.calculation.type === "percent_of_room" ? charge.calculation.basisPoints : 0),
    0n,
  );
  for (const charge of includedPercents) {
    if (charge.calculation.type !== "percent_of_room") continue;
    const amount = divRoundHalfUp(
      remainder * BigInt(charge.calculation.basisPoints),
      10_000n + includedBasisPoints,
    );
    components.push(componentAmount(charge, amount, currency));
  }

  let added = 0n;
  for (const charge of plan.charges) {
    if (charge.included) continue;
    const calc = charge.calculation;
    let amount: bigint;
    if (calc.type === "percent_of_room") amount = percentOf(room, calc.basisPoints);
    else if (calc.type === "fixed_per_night") amount = parseNonNegativeMinor(calc.amountMinor);
    else if (calc.type === "fixed_per_person_night")
      amount = parseNonNegativeMinor(calc.amountMinor) * occupants;
    else continue; // fixed_per_stay is added once for the stay
    added += amount;
    components.push(componentAmount(charge, amount, currency));
  }

  return {
    line: {
      date: rule.date,
      base: money(base, currency),
      extraAdults,
      extraChildren,
      room: money(room, currency),
      components,
      total: money(room + added, currency),
      ruleRevision: rule.revision,
    },
  };
}

function sum(values: Money[], currency: string): Money {
  return money(
    values.reduce((total, value) => total + BigInt(value.amountMinor), 0n),
    currency,
  );
}

/**
 * Quotes one stay item for one rate plan and room type. `rules` must contain the rules
 * for every night in [arrival, departure) plus the departure date when it exists.
 * Never reserves inventory; availability is checked by the reservation module.
 */
export function quoteStay(
  plan: RatePlan,
  roomType: RoomTypeCapacity,
  request: QuoteRequest,
  ruleList: readonly NightRule[],
): StayQuote {
  const nights = eachNight(request.arrival, request.departure);
  const context = {
    ratePlanId: plan.id,
    ratePlanRevision: plan.revision,
    roomTypeId: roomType.id,
    arrival: request.arrival,
    departure: request.departure,
    nights: nightsBetween(request.arrival, request.departure),
    adults: request.adults,
    children: request.children,
    isFixture: plan.isFixture,
    holdsInventory: false as const,
  };
  if (request.ratePlanId !== plan.id || request.roomTypeId !== roomType.id) {
    throw new RangeError("La solicitud no corresponde al plan o tipo de habitación cargado.");
  }
  if (nights.length < 1 || nights.length > MAX_QUOTE_NIGHTS) {
    throw new RangeError(`La estadía debe tener entre 1 y ${MAX_QUOTE_NIGHTS} noches.`);
  }

  const rules = new Map<LocalDate, NightRule>();
  for (const rule of ruleList) {
    if (rule.roomTypeId === roomType.id) rules.set(rule.date, rule);
  }

  const violations = evaluateRestrictions(plan, roomType, request, rules);
  if (violations.length > 0) return { ...context, outcome: "restricted", violations };

  const missing: MissingConfiguration[] = [];
  if (plan.chargesStatus !== "configured") {
    missing.push({
      code: "charges_pending",
      date: null,
      message:
        "El tratamiento de impuestos y cargos de este plan no está confirmado; no se puede cotizar un total.",
    });
  }
  missing.push(...validateCharges(plan));
  for (const night of nights) {
    const rule = rules.get(night);
    if (!rule || rule.amountMinor === null) {
      missing.push({
        code: "rate_missing",
        date: night,
        message: `No hay tarifa configurada para la noche del ${formatDate(night)}.`,
      });
    }
  }
  if (missing.length > 0) return { ...context, outcome: "pending_configuration", missing };

  const nightly: NightlyLine[] = [];
  for (const night of nights) {
    const priced = priceNight(plan, rules.get(night)!, request.adults, request.children);
    if ("problem" in priced) missing.push(priced.problem);
    else nightly.push(priced.line);
  }
  if (missing.length > 0) return { ...context, outcome: "pending_configuration", missing };

  const currency = plan.currency;
  const stayComponents = plan.charges
    .filter((charge) => !charge.included && charge.calculation.type === "fixed_per_stay")
    .map((charge) =>
      componentAmount(
        charge,
        parseNonNegativeMinor((charge.calculation as { amountMinor: string }).amountMinor),
        currency,
      ),
    );

  const componentTotals = plan.charges.map((charge) => {
    const amounts = [
      ...nightly.flatMap((line) => line.components.filter((c) => c.code === charge.code)),
      ...stayComponents.filter((c) => c.code === charge.code),
    ].map((c) => c.amount);
    return componentAmount(charge, BigInt(sum(amounts, currency).amountMinor), currency);
  });

  const roomTotal = sum(
    nightly.map((line) => line.room),
    currency,
  );
  const includedTotal = sum(
    componentTotals.filter((c) => c.included).map((c) => c.amount),
    currency,
  );
  const addedTotal = sum(
    componentTotals.filter((c) => !c.included).map((c) => c.amount),
    currency,
  );

  return {
    ...context,
    outcome: "quoted",
    currency,
    nightly,
    stayComponents,
    componentTotals,
    roomTotal,
    includedTotal,
    addedTotal,
    total: money(BigInt(roomTotal.amountMinor) + BigInt(addedTotal.amountMinor), currency),
  };
}

/** Totals per currency across quoted stays. Different currencies are never summed. */
export function totalsByCurrency(quotes: readonly StayQuote[]): Money[] {
  const totals = new Map<string, bigint>();
  for (const quote of quotes) {
    if (quote.outcome !== "quoted") continue;
    totals.set(
      quote.currency,
      (totals.get(quote.currency) ?? 0n) + BigInt(quote.total.amountMinor),
    );
  }
  return [...totals.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, amount]) => money(amount, currency));
}
