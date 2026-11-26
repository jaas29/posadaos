import { formatLocalDate, nightsBetween } from "@/contracts/dates";
import type { RoomAssignmentSegment } from "@/contracts/reservations";
import { RoomMarker } from "@/ui/workspace";
import { isRoomMove } from "./segments";

export type RoomLookup = Map<string, { code: string; name: string }>;

const SHORT_DATE = new Intl.DateTimeFormat("es-CR", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});

/** Current room allocation of a stay item, one line per segment (room moves included). */
export function SegmentList({
  itemId,
  segments,
  rooms,
}: {
  itemId: string;
  segments: RoomAssignmentSegment[];
  rooms: RoomLookup;
}) {
  const moved = isRoomMove(segments);
  return (
    <ol
      className="space-y-0.5"
      data-testid={`segments-${itemId}`}
      aria-label="Asignación de habitación"
    >
      {segments.map((segment) => {
        const room = segment.roomId ? rooms.get(segment.roomId) : undefined;
        const nights = nightsBetween(segment.arrival, segment.departure);
        return (
          <li key={segment.arrival} data-testid="assignment-segment" data-room={room?.code ?? ""}>
            {segment.roomId ? (
              <RoomMarker code={room?.code ?? "Habitación desconocida"} />
            ) : (
              <RoomMarker code={null} />
            )}
            {segments.length > 1 ? (
              <span className="text-xs text-stone-600">
                {" "}
                · {formatLocalDate(segment.arrival, SHORT_DATE)} →{" "}
                {formatLocalDate(segment.departure, SHORT_DATE)} ({nights} noche
                {nights === 1 ? "" : "s"})
              </span>
            ) : null}
          </li>
        );
      })}
      {moved ? <li className="text-xs text-amber-800">Incluye cambio de habitación.</li> : null}
    </ol>
  );
}

/** Room ID → code/name for the property, plus any rooms named directly by the module. */
export function roomLookup(
  roomTypes: { rooms: { id: string; code: string; name: string }[] }[],
  extra: ({ id: string; code: string; name: string } | null)[] = [],
): RoomLookup {
  const map: RoomLookup = new Map();
  for (const room of [...roomTypes.flatMap((t) => t.rooms), ...extra]) {
    if (room) map.set(room.id, { code: room.code, name: room.name });
  }
  return map;
}
