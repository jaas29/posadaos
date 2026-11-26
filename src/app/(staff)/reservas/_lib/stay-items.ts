// Multi-room stay item drafts shared by the create and change forms. Field names are
// `item.<n>.<field>` so one ordinary form submits the full stay-item set.
import { formatLocalDate, isLocalDate, nightsBetween, type LocalDate } from "@/contracts/dates";
import type { StayItemDetail } from "@/contracts/reservations";

export const ITEM_FIELDS = [
  "id",
  "roomTypeId",
  "roomId",
  "arrival",
  "departure",
  "adults",
  "children",
  "ratePlanId",
  "acceptedTotalMinor",
  "acceptedRatePlanRevision",
  "acceptedPriceAcknowledged",
] as const;
export type ItemField = (typeof ITEM_FIELDS)[number];
export type StayItemDraft = Record<Exclude<ItemField, "acceptedPriceAcknowledged">, string> & {
  acceptedPriceAcknowledged: "" | "si";
};

export const MAX_ITEMS = 10;

export const itemFieldName = (index: number, field: ItemField) => `item.${index}.${field}`;

export function emptyDraft(base: Partial<StayItemDraft> = {}): StayItemDraft {
  return {
    id: "",
    roomTypeId: "",
    roomId: "",
    arrival: "",
    departure: "",
    adults: "2",
    children: "0",
    ratePlanId: "",
    acceptedTotalMinor: "",
    acceptedRatePlanRevision: "",
    acceptedPriceAcknowledged: "",
    ...base,
  };
}

export function draftFromItem(item: StayItemDetail): StayItemDraft {
  return {
    id: item.id,
    roomTypeId: item.roomTypeId,
    roomId: "",
    arrival: item.arrival,
    departure: item.departure,
    adults: String(item.adults),
    children: String(item.children),
    ratePlanId: "",
    acceptedTotalMinor: "",
    acceptedRatePlanRevision: "",
    acceptedPriceAcknowledged: "",
  };
}

/** Reads every `item.<n>.*` group in submission order. */
export function readItemDrafts(formData: FormData): StayItemDraft[] {
  const indices = new Set<number>();
  for (const key of formData.keys()) {
    const match = /^item\.(\d+)\./.exec(key);
    if (match) indices.add(Number(match[1]));
  }
  return [...indices]
    .sort((a, b) => a - b)
    .slice(0, MAX_ITEMS + 1)
    .map(
      (index) =>
        Object.fromEntries(
          ITEM_FIELDS.map((field) => [
            field,
            String(formData.get(itemFieldName(index, field)) ?? "").trim(),
          ]),
        ) as StayItemDraft,
    );
}

/** Flattens drafts back to form values for state round-trips. */
export function draftsToValues(drafts: StayItemDraft[]): Record<string, string> {
  const values: Record<string, string> = { itemCount: String(drafts.length) };
  drafts.forEach((draft, index) => {
    for (const field of ITEM_FIELDS) values[itemFieldName(index, field)] = draft[field];
  });
  return values;
}

export function draftsFromValues(values: Record<string, string> | undefined): StayItemDraft[] {
  const count = Number(values?.itemCount ?? 0);
  if (!values || !Number.isInteger(count) || count < 1) return [];
  return Array.from(
    { length: Math.min(count, MAX_ITEMS) },
    (_, index) =>
      Object.fromEntries(
        ITEM_FIELDS.map((field) => [field, values[itemFieldName(index, field)] ?? ""]),
      ) as StayItemDraft,
  );
}

/** Contract item shape (string numbers are coerced by the module schema). */
export function toItemInput(draft: StayItemDraft, { includeId }: { includeId: boolean }) {
  return {
    ...(includeId && draft.id ? { id: draft.id } : {}),
    roomTypeId: draft.roomTypeId,
    roomId: draft.roomId,
    arrival: draft.arrival,
    departure: draft.departure,
    adults: draft.adults,
    children: draft.children || "0",
    ...(draft.ratePlanId ? { ratePlanId: draft.ratePlanId } : {}),
    ...(draft.acceptedTotalMinor ? { acceptedTotalMinor: draft.acceptedTotalMinor } : {}),
    ...(draft.acceptedRatePlanRevision
      ? { acceptedRatePlanRevision: draft.acceptedRatePlanRevision }
      : {}),
    ...(draft.acceptedPriceAcknowledged
      ? { acceptedPriceAcknowledged: draft.acceptedPriceAcknowledged }
      : {}),
  };
}

function describeDates(arrival: string, departure: string) {
  if (!isLocalDate(arrival) || !isLocalDate(departure)) return `${arrival} → ${departure}`;
  const nights = nightsBetween(arrival, departure);
  return `${formatLocalDate(arrival)} → ${formatLocalDate(departure as LocalDate)} (${nights} noche${nights === 1 ? "" : "s"})`;
}

export interface ChangeSummary {
  lines: string[];
  removed: number;
  changed: boolean;
}

/**
 * Human-reviewable difference between the stored stay items and the edited set, shown
 * before the user commits a change.
 */
export function describeChanges(
  original: StayItemDetail[],
  drafts: StayItemDraft[],
  typeName: (id: string) => string,
  notes?: { before: string; after: string },
): ChangeSummary {
  const lines: string[] = [];
  const keptIds = new Set(drafts.map((d) => d.id).filter(Boolean));
  let removed = 0;

  original.forEach((item, index) => {
    if (!keptIds.has(item.id)) {
      removed += 1;
      lines.push(
        `Se quitará la habitación ${index + 1} (${item.roomTypeName}, ${describeDates(item.arrival, item.departure)}). Su historial se conserva.`,
      );
    }
  });

  drafts.forEach((draft, index) => {
    const label = `Habitación ${index + 1}`;
    const before = original.find((item) => item.id === draft.id);
    if (!before) {
      lines.push(
        `${label}: nueva, ${typeName(draft.roomTypeId)}, ${describeDates(draft.arrival, draft.departure)}, ${draft.adults || 0} adulto(s), ${draft.children || 0} niño(s).`,
      );
      return;
    }
    if (before.roomTypeId !== draft.roomTypeId) {
      lines.push(
        `${label}: tipo ${before.roomTypeName} → ${typeName(draft.roomTypeId)}. Quedará sin asignar; asigne una habitación después de guardar.`,
      );
    }
    if (before.arrival !== draft.arrival || before.departure !== draft.departure) {
      lines.push(
        `${label}: fechas ${describeDates(before.arrival, before.departure)} → ${describeDates(draft.arrival, draft.departure)}. Quedará sin asignar; asigne una habitación después de guardar.`,
      );
    }
    if (String(before.adults) !== draft.adults || String(before.children) !== draft.children) {
      lines.push(
        `${label}: huéspedes ${before.adults}+${before.children} → ${draft.adults || 0}+${draft.children || 0} (adultos+niños).`,
      );
    }
  });

  if (notes && notes.before.trim() !== notes.after.trim()) lines.push("Notas actualizadas.");
  return { lines, removed, changed: lines.length > 0 };
}
