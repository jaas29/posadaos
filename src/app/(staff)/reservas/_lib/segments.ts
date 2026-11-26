// Room-assignment segments of one stay item. An assignment is a contiguous ordered
// partition of [arrival, departure); `roomId: null` keeps a portion unassigned.
import { addDays, isLocalDate, nightsBetween, type LocalDate } from "@/contracts/dates";
import type { RoomAssignmentSegment, StayItemDetail } from "@/contracts/reservations";

/** Current segments: P02 `assignments` when present, else the P01 single assignment. */
export function currentSegments(item: StayItemDetail): RoomAssignmentSegment[] {
  if (item.assignments && item.assignments.length > 0) {
    return [...item.assignments].sort((a, b) => (a.arrival < b.arrival ? -1 : 1));
  }
  return [
    { roomId: item.assignedRoom?.id ?? null, arrival: item.arrival, departure: item.departure },
  ];
}

export function isRoomMove(segments: RoomAssignmentSegment[]): boolean {
  return new Set(segments.map((s) => s.roomId ?? "")).size > 1;
}

/** Draft as edited in the form: each segment ends on `departure`; the next starts there. */
export interface SegmentDraft {
  roomId: string;
  departure: string;
}

export function draftsFromSegments(segments: RoomAssignmentSegment[]): SegmentDraft[] {
  return segments.map((s) => ({ roomId: s.roomId ?? "", departure: s.departure }));
}

export const segmentFieldName = (index: number, field: keyof SegmentDraft) =>
  `segment.${index}.${field}`;

export function readSegmentDrafts(formData: FormData): SegmentDraft[] {
  const indices = new Set<number>();
  for (const key of formData.keys()) {
    const match = /^segment\.(\d+)\./.exec(key);
    if (match) indices.add(Number(match[1]));
  }
  return [...indices]
    .sort((a, b) => a - b)
    .slice(0, 91)
    .map((index) => ({
      roomId: String(formData.get(segmentFieldName(index, "roomId")) ?? ""),
      departure: String(formData.get(segmentFieldName(index, "departure")) ?? ""),
    }));
}

export function segmentDraftValues(drafts: SegmentDraft[]): Record<string, string> {
  const values: Record<string, string> = { segmentCount: String(drafts.length) };
  drafts.forEach((draft, index) => {
    values[segmentFieldName(index, "roomId")] = draft.roomId;
    values[segmentFieldName(index, "departure")] = draft.departure;
  });
  return values;
}

export function segmentDraftsFromValues(values: Record<string, string> | undefined) {
  const count = Number(values?.segmentCount ?? 0);
  if (!values || !Number.isInteger(count) || count < 1) return [];
  return Array.from({ length: count }, (_, index) => ({
    roomId: values[segmentFieldName(index, "roomId")] ?? "",
    departure: values[segmentFieldName(index, "departure")] ?? "",
  }));
}

export type SegmentValidation =
  { ok: true; segments: RoomAssignmentSegment[] } | { ok: false; message: string; index: number };

/**
 * Builds the ordered partition from drafts. The final segment always ends on the stay
 * departure; adjacent segments in the same room are merged.
 */
export function buildSegments(
  stay: { arrival: LocalDate; departure: LocalDate },
  drafts: SegmentDraft[],
): SegmentValidation {
  if (drafts.length === 0) {
    return { ok: false, message: "Indique al menos un tramo de asignación.", index: 0 };
  }
  const segments: RoomAssignmentSegment[] = [];
  let start = stay.arrival;
  for (const [index, draft] of drafts.entries()) {
    const last = index === drafts.length - 1;
    const end = last ? stay.departure : draft.departure;
    if (!isLocalDate(end)) {
      return { ok: false, message: `Indique una fecha válida para el tramo ${index + 1}.`, index };
    }
    if (end <= start) {
      return {
        ok: false,
        message: `El tramo ${index + 1} debe terminar después de comenzar (al menos una noche).`,
        index,
      };
    }
    if (end > stay.departure || (!last && end >= stay.departure)) {
      return {
        ok: false,
        message: `El tramo ${index + 1} debe terminar antes de la salida de la estadía.`,
        index,
      };
    }
    const roomId = draft.roomId === "" ? null : draft.roomId;
    const previous = segments[segments.length - 1];
    if (previous && previous.roomId === roomId) previous.departure = end;
    else segments.push({ roomId, arrival: start, departure: end });
    start = end;
  }
  return { ok: true, segments };
}

/** Splits the last segment so staff can enter a room move with visible controls. */
export function splitLastSegment(
  stay: { arrival: LocalDate; departure: LocalDate },
  drafts: SegmentDraft[],
): SegmentDraft[] {
  const previousEnd = drafts.length > 1 ? drafts[drafts.length - 2]!.departure : stay.arrival;
  const start = isLocalDate(previousEnd) ? previousEnd : stay.arrival;
  const nights = nightsBetween(start, stay.departure);
  if (nights < 2) return drafts;
  const boundary = addDays(start, Math.floor(nights / 2));
  const head = drafts.slice(0, -1);
  const last = drafts[drafts.length - 1]!;
  return [
    ...head,
    { roomId: last.roomId, departure: boundary },
    { roomId: "", departure: stay.departure },
  ];
}

/** Removes a segment; its nights join the previous segment (or the next, for the first). */
export function removeSegment(drafts: SegmentDraft[], index: number): SegmentDraft[] {
  if (drafts.length < 2) return drafts;
  if (index === drafts.length - 1) {
    const head = drafts.slice(0, -2);
    const previous = drafts[drafts.length - 2]!;
    return [...head, { roomId: previous.roomId, departure: drafts[index]!.departure }];
  }
  return drafts.filter((_, i) => i !== index);
}

export interface RoomOccupancy {
  roomId: string;
  code: string;
  arrival: LocalDate;
  departure: LocalDate;
}

/** Other stays that occupy a room during [from, to); a hint only, the server decides. */
export function occupancyConflicts(
  occupancy: RoomOccupancy[],
  roomId: string,
  from: LocalDate,
  to: LocalDate,
): RoomOccupancy[] {
  return occupancy.filter((o) => o.roomId === roomId && o.arrival < to && from < o.departure);
}
