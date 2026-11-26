import { PageHeader } from "@/ui/workspace";
import styles from "../_components/records.module.css";
import type { Metadata } from "next";
import { addDays, localToday } from "@/contracts/dates";
import { listRoomTypes } from "@/modules/property";
import { createUserClient } from "@/platform/supabase/server";
import { Alert } from "@/ui/alert";
import { authorize } from "@/modules/access";
import { requireStaff } from "../../staff-context";
import { bookingPrefill } from "../../_lib/proposal-prefill";
import { ReservationForm } from "./reservation-form";
import { getRateContext } from "../../tarifas/_lib/context";

export const metadata: Metadata = { title: "Nueva reserva" };

export default async function NewReservationPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { actor } = await requireStaff();
  if (!authorize(actor, "reservations.manage")) {
    return <Alert tone="error">No tiene permiso para crear reservas en este hotel.</Alert>;
  }
  const roomTypes = await listRoomTypes(await createUserClient(), actor.property.id);
  const rateContext = await getRateContext();
  const listedPlans =
    rateContext.service.mode === "database" ? await rateContext.service.listPlans() : null;
  const ratePlans =
    listedPlans?.status === "ok"
      ? listedPlans.data.map(({ id, name, currency }) => ({ id, name, currency }))
      : [];
  const today = localToday(actor.property.timezone);
  const prefill = bookingPrefill(await searchParams, roomTypes, ratePlans);

  return (
    <div className={`${styles.workspace} space-y-6`}>
      <PageHeader
        title="Nueva reserva"
        eyebrow="RECEPCIÓN"
        description={<>{actor.property.name}</>}
        back={{ href: "/reservas", label: "Reservas" }}
      />
      <ReservationForm
        roomTypes={roomTypes}
        ratePlans={ratePlans}
        idempotencyKey={crypto.randomUUID()}
        defaultArrival={prefill?.arrival ?? today}
        defaultDeparture={prefill?.departure ?? addDays(today, 1)}
        prefill={prefill}
      />
    </div>
  );
}
