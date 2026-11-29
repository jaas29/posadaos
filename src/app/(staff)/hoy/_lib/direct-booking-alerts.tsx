import Link from "next/link";
import { z } from "zod";
import type { createUserClient } from "@/platform/supabase/server";
import { Alert } from "@/ui/alert";

const alerts = z.array(
  z.object({ id: z.uuid(), code: z.string(), pending: z.boolean(), email_queued: z.boolean() }),
);

export async function readDirectBookingAlerts(
  client: Awaited<ReturnType<typeof createUserClient>>,
  propertyId: string,
) {
  const result = await client.rpc("list_recent_direct_bookings", { p_property_id: propertyId });
  const parsed = alerts.safeParse(result.data);
  return parsed.success ? parsed.data : null;
}

export function DirectBookingAlerts({ bookings }: { bookings: z.infer<typeof alerts> | null }) {
  if (!bookings)
    return <Alert tone="error">No se pudieron cargar las reservas web recientes.</Alert>;
  if (!bookings.length) return null;
  return (
    <Alert title="Reservas directas de la web">
      <ul className="mt-1 space-y-1">
        {bookings.map((reservation) => (
          <li key={reservation.id}>
            <Link className="font-semibold underline" href={`/reservas/${reservation.id}`}>
              {reservation.code}
            </Link>
            {reservation.pending ? " · Pendiente de confirmación" : ""}
            {reservation.email_queued ? "" : " · Contactar al huésped"}
          </li>
        ))}
      </ul>
    </Alert>
  );
}
