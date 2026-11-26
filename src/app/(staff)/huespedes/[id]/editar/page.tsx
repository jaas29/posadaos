import type { Route } from "next";
import { PageHeader } from "@/ui/workspace";
import styles from "../../../reservas/_components/records.module.css";
import type { Metadata } from "next";
import { authorize } from "@/modules/access";
import { Alert } from "@/ui/alert";
import { GuestForm } from "../../_lib/guest-form";
import { requireGuestStaff } from "../../_lib/services";

export const metadata: Metadata = { title: "Editar huésped" };

export default async function EditGuestPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { actor, guests } = await requireGuestStaff();
  if (!authorize(actor, "reservations.manage")) {
    return <Alert tone="error">No tiene permiso para modificar huéspedes en este hotel.</Alert>;
  }
  const result = await guests.getGuest(id);
  if (result.status !== "ok") return <Alert tone="error">{result.message}</Alert>;
  const g = result.data;
  return (
    <div className={`${styles.workspace} space-y-6`}>
      <PageHeader
        title={`Editar huésped · ${g.fullName}`}
        eyebrow="RECEPCIÓN"
        description={
          <>
            ID {g.id.slice(0, 8)} · revisión {g.revision} · {actor.property.name}
          </>
        }
        back={{ href: `/huespedes/${g.id}` as Route, label: "Ficha del huésped" }}
      />
      <GuestForm
        mode="edit"
        idempotencyKey={crypto.randomUUID()}
        guestId={g.id}
        revision={g.revision}
        initial={{
          fullName: g.fullName,
          email: g.email ?? "",
          phone: g.phone ?? "",
          notes: g.notes ?? "",
        }}
        cancelHref={`/huespedes/${g.id}`}
      />
    </div>
  );
}
