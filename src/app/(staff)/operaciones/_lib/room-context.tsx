import Link from "next/link";
import type { CalendarEntry } from "@/contracts/reservations";
import { StateLabel } from "@/ui/workspace";

/** A local calendar projection is context, never a cleanliness or selling assertion. */
export function RoomOccupancy({
  entries,
  roomId,
}: {
  entries: CalendarEntry[] | null;
  roomId: string;
}) {
  if (!entries) return <StateLabel>Ocupación sin verificar</StateLabel>;
  const stays = entries.filter((e) => e.roomId === roomId && e.status !== "checked_out");
  if (!stays.length) return <StateLabel>Sin estadía local en esta noche</StateLabel>;
  return (
    <div className="space-y-2">
      {stays.map((e) => (
        <p key={`${e.stayItemId}:${e.arrival}`}>
          <StateLabel tone="information">
            {e.status === "in_house" ? "En casa" : "Estadía prevista"}
          </StateLabel>{" "}
          <Link className="text-brand-700 underline" href={`/reservas/${e.reservationId}`}>
            {e.guestName}
          </Link>
        </p>
      ))}
    </div>
  );
}
