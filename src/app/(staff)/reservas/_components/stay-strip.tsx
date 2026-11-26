import { formatLocalDate } from "@/contracts/dates";
import type { ReservationDetail } from "@/contracts/reservations";
import { currentSegments } from "../_lib/segments";
import { SegmentList, type RoomLookup } from "../_lib/segment-list";
import styles from "./records.module.css";

export function StayStrip({
  reservation,
  rooms,
}: {
  reservation: ReservationDetail;
  rooms: RoomLookup;
}) {
  return (
    <div className={styles.strip} aria-label="Habitaciones y fechas de la estadía">
      {reservation.items.map((item) => (
        <div className={styles.stripItem} key={item.id}>
          <SegmentList itemId={item.id} segments={currentSegments(item)} rooms={rooms} />
          <div>
            <p className="font-semibold">
              {formatLocalDate(item.arrival)} → {formatLocalDate(item.departure)}
            </p>
            <p className="mt-1 text-sm text-stone-600">
              {item.nights} noche(s) · {item.adults} adulto(s)
              {item.children ? ` · ${item.children} niño(s)` : ""} · {item.roomTypeName}
            </p>
          </div>
        </div>
      ))}
    </div>
  );
}
