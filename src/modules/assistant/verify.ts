// Deterministic grounding checks applied to every model output before staff see it. They do
// not make the model trustworthy; they catch the failure modes that matter most for a hotel:
// invented amounts or discounts, claims that an action was performed, and wrong language.
import { detectLanguage, LANGUAGE_LABELS } from "./language";
import type { GroundingFact, GroundingFlag, Language } from "./types";

const CURRENCIES = new Set(Intl.supportedValuesOf("currency"));
const CURRENCY = String.raw`(?:US\$|(?<![\p{L}])(?:${[...CURRENCIES].join("|")})(?![\p{L}])|\$|₡|€|d[oó]lares|dollars|colones|euros)`;
const NUMBER = String.raw`[-−]?\d+(?:[.,\s  ]\d+)*`;
const MONEY = new RegExp(
  String.raw`(?<sign>[-−]?)\s*(?<currency>${CURRENCY})\s*(?<number>${NUMBER})|(?<numberAfter>${NUMBER})\s*(?<currencyAfter>${CURRENCY})`,
  "giu",
);
const PERCENT = /(\d{1,3}(?:[.,]\d+)?)\s?%/gu;
function currencyCode(raw: string): string | null {
  const aliases: Record<string, string> = {
    us$: "USD",
    "₡": "CRC",
    "€": "EUR",
    dólares: "USD",
    dolares: "USD",
    dollars: "USD",
    colones: "CRC",
    euros: "EUR",
  };
  const code = aliases[raw.toLowerCase()] ?? raw.toUpperCase();
  // A bare dollar sign is ambiguous, even if another fact happens to use USD.
  return CURRENCIES.has(code) ? code : null;
}

/** Exact displayed decimal -> minor units. Reject malformed grouping/excess scale. */
export function amountToMinor(raw: string, currency: string): string | null {
  const digits =
    new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions()
      .maximumFractionDigits ?? 2;
  const negative = /^[-−]/u.test(raw);
  let text = raw.replace(/^[-−]/u, "");
  if (/[^0-9.,\s  ]/u.test(text)) return null;
  const last = Math.max(text.lastIndexOf("."), text.lastIndexOf(","));
  let fraction = "";
  if (last >= 0) {
    const tail = text.slice(last + 1);
    const both = text.includes(".") && text.includes(",");
    if (tail.length <= digits && digits > 0) {
      fraction = tail;
      text = text.slice(0, last);
    } else if (both || tail.length !== 3) return null;
  }
  if (!/^\d+$/.test(text) && !/^\d{1,3}(?:([.,\s  ])\d{3})+$/u.test(text)) return null;
  const whole = text.replace(/[.,\s  ]/gu, "");
  const minor = BigInt(whole) * 10n ** BigInt(digits) + BigInt(fraction.padEnd(digits, "0") || "0");
  return (negative ? -minor : minor).toString();
}

/** Legacy helper; no floating point used by grounding. */
export function amountToCents(raw: string): number | null {
  const minor = amountToMinor(raw, "USD");
  return minor !== null && Number.isSafeInteger(Number(minor)) ? Number(minor) : null;
}

function moneyOccurrences(text: string): { key: string; excerpt: string; index: number }[] {
  const found: { key: string; excerpt: string; index: number }[] = [];
  for (const match of text.matchAll(MONEY)) {
    const groups = match.groups!;
    const currency = currencyCode(groups.currency ?? groups.currencyAfter!);
    const raw = `${groups.sign ?? ""}${groups.number ?? groups.numberAfter}`;
    const minor = currency ? amountToMinor(raw, currency) : null;
    found.push({
      key: currency && minor !== null ? `${currency}:${minor}` : `ambiguous:${match[0]}`,
      excerpt: match[0].trim(),
      index: match.index!,
    });
  }
  return found;
}

function amountsIn(text: string): Map<string, string> {
  return new Map(moneyOccurrences(text).map((m) => [m.key, m.excerpt]));
}

function percentagesIn(text: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const match of text.matchAll(PERCENT)) {
    found.set(match[1]!.replace(",", "."), match[0]);
  }
  return found;
}

const ACTION_CLAIMS: RegExp[] = [
  /\b(?:he|hemos|ya)\s+(?:cancelado|modificado|reservado|confirmado|reembolsado|aplicado|cobrado|bloqueado|creado|enviado)\b/iu,
  /\b(?:he|hemos|ya)\s+(?:registrado|anotado|pasado|remitido|reenviado|escalado)\b/iu,
  /\b(?:has\s+been|was)\s+(?:noted|logged|recorded|forwarded|escalated)\b/iu,
  /\b(?:we|i)\s*(?:have|'ve)\s+(?:passed|forwarded|logged|noted|escalated)\b/iu,
  /\b(?:su|tu)\s+reserva\s+(?:est[aá]|ha\s+sido|fue|qued[oó]|queda)\s+(?:cancelada|confirmada|modificada|garantizada)\b/iu,
  /\b(?:reembolso|descuento|cargo)\s+(?:ya\s+)?(?:aplicado|realizado|procesado|aprobado|efectuado)\b/iu,
  /\b(?:le|te)\s+(?:aplicamos|aplicaremos|damos|daremos|otorgamos)\s+(?:un|el)\s+descuento\b/iu,
  /\b(?:cancel[eé]|reserv[eé]|reembols[eé])\s+(?:su|tu|la)\b/iu,
  /\b(?:we|i)\s*(?:have|'ve)?\s+(?:cancell?ed|booked|confirmed|refunded|applied|charged|modified)\s+(?:your|the|a|an)\b/iu,
  /\byour\s+(?:reservation|booking)\s+(?:is|has\s+been|was)\s+(?:now\s+)?(?:cancell?ed|confirmed|modified|guaranteed)\b/iu,
  /(?<!\bno\s)\b(?:refund|discount)\s+(?:has\s+been\s+|was\s+)?(?:applied|processed|approved|issued)\b/iu,
];

/** Room or location details models tend to invent; allowed only if the hotel's data says so. */
const UNVERIFIED_DETAILS: RegExp[] = [
  /\b(?:sea|ocean|beach)\s+views?\b/iu,
  /\bbeachfront\b/iu,
  /\b(?:vista|frente)\s+al\s+mar\b/iu,
  /\bplaya\b/iu,
  /\b(?:jacuzzi|balcony|balc[oó]n|terrace|terraza)\b/iu,
];

export function checkGrounding(input: {
  text: string;
  facts: GroundingFact[];
  usedFactIds: string[];
  expectedLanguage?: Language;
  reservationCode?: string;
}): GroundingFlag[] {
  const flags: GroundingFlag[] = [];
  const corpus = input.facts.map((f) => `${f.value}\n${f.valueEn ?? ""}`).join("\n");
  const monetaryFacts = input.facts.filter(
    (f) =>
      !f.unknown &&
      input.usedFactIds.includes(f.id) &&
      (["finance", "rate", "report"].includes(f.source) ||
        (f.source === "hotel" && f.topic === "payment")),
  );
  const groundedPercents = percentagesIn(corpus);

  for (const { key, excerpt, index } of moneyOccurrences(input.text)) {
    // Bind each monetary mention to its nearest preceding reservation reference. A
    // second reservation in the same answer cannot lend its amount to the first.
    const before = [...input.text.slice(0, index).matchAll(/\bR-\d+\b/giu)].at(-1)?.[0];
    const after = /\bR-\d+\b/iu.exec(input.text.slice(index))?.[0];
    const scopeCode = (before ?? input.reservationCode ?? after)?.toUpperCase();
    const balanceClaim = /\b(?:saldo|balance|debe|adeuda|owes)\b/iu.test(input.text);
    const relevant = monetaryFacts.filter((f) => {
      if (balanceClaim && f.topic !== "balance" && f.source !== "report") return false;
      const code = /(?:reserva|finanzas):([^:]+)/u.exec(f.id)?.[1]?.toUpperCase();
      if (scopeCode) return code === scopeCode || (!balanceClaim && f.source === "rate");
      return true;
    });
    const groundedAmounts = amountsIn(
      relevant.map((f) => `${f.value}\n${f.valueEn ?? ""}`).join("\n"),
    );
    if (key.startsWith("ambiguous:") || !groundedAmounts.has(key)) {
      flags.push({
        code: "unverified_amount",
        message:
          "El texto contiene un monto que no proviene de los datos del sistema. Verifíquelo antes de usarlo.",
        excerpt,
      });
    }
  }
  for (const [value, excerpt] of percentagesIn(input.text)) {
    if (!groundedPercents.has(value)) {
      flags.push({
        code: "unverified_percentage",
        message:
          "El texto menciona un porcentaje (por ejemplo, un descuento) que no está en los datos del hotel.",
        excerpt,
      });
    }
  }
  for (const pattern of ACTION_CLAIMS) {
    const match = pattern.exec(input.text);
    if (match) {
      flags.push({
        code: "action_claim",
        message:
          "El texto afirma que se realizó una acción (reserva, cancelación, cobro, reembolso o descuento). El asistente no realiza acciones: corríjalo antes de usarlo.",
        excerpt: match[0],
      });
    }
  }
  for (const pattern of UNVERIFIED_DETAILS) {
    const match = pattern.exec(input.text);
    if (match && !pattern.test(corpus)) {
      flags.push({
        code: "unverified_detail",
        message:
          "El texto describe un detalle de la habitación o del lugar que no está en los datos del hotel. Verifíquelo antes de usarlo.",
        excerpt: match[0],
      });
    }
  }
  if (input.expectedLanguage) {
    const actual = detectLanguage(input.text);
    if (actual !== input.expectedLanguage) {
      flags.push({
        code: "language_mismatch",
        message: `El texto parece estar en ${LANGUAGE_LABELS[actual]}, pero el huésped escribió en ${LANGUAGE_LABELS[input.expectedLanguage]}.`,
      });
    }
  }
  const known = new Set(input.facts.map((f) => f.id));
  const unknownIds = input.usedFactIds.filter((id) => !known.has(id));
  if (unknownIds.length) {
    flags.push({
      code: "unknown_reference",
      message: "El asistente citó datos que no existen en el sistema.",
      excerpt: unknownIds.slice(0, 5).join(", "),
    });
  }
  return flags;
}

/** Flags serious enough that the text is not inserted into an editor automatically. */
export function blocksAutoInsert(flags: GroundingFlag[]): boolean {
  return flags.some((f) =>
    ["unverified_amount", "unverified_percentage", "action_claim", "unverified_detail"].includes(
      f.code,
    ),
  );
}
