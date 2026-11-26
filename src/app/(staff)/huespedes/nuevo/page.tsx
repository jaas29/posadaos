import { PageHeader } from "@/ui/workspace";
import styles from "../../reservas/_components/records.module.css";
import type { Metadata } from "next";
import { authorize } from "@/modules/access";
import { Alert } from "@/ui/alert";
import { GuestForm } from "../_lib/guest-form";
import { requireGuestStaff } from "../_lib/services";

export const metadata: Metadata = { title: "Nuevo huésped" };

export default async function NewGuestPage({
  searchParams,
}: {
  searchParams: Promise<{ reserva?: string }>;
}) {
  const { actor } = await requireGuestStaff();
  if (!authorize(actor, "reservations.manage")) {
    return <Alert tone="error">No tiene permiso para crear huéspedes en este hotel.</Alert>;
  }
  const { reserva } = await searchParams;
  const returnTo =
    reserva && /^[0-9a-f-]{36}$/.test(reserva) ? `/reservas/${reserva}/estadia` : undefined;
  return (
    <div className={`${styles.workspace} space-y-6`}>
      <PageHeader
        title="Nuevo huésped"
        eyebrow="RECEPCIÓN"
        description={
          <>
            {actor.property.name}
            {returnTo ? " · al guardar volverá a la estadía para vincularlo" : ""}
          </>
        }
        back={{ href: "/huespedes", label: "Huéspedes" }}
      />
      <GuestForm
        mode="create"
        idempotencyKey={crypto.randomUUID()}
        initial={{ fullName: "", email: "", phone: "", notes: "" }}
        returnTo={returnTo}
        cancelHref={returnTo ?? "/huespedes"}
      />
    </div>
  );
}
