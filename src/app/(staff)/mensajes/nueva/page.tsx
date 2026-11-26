import type { Metadata, Route } from "next";
import Link from "next/link";
import { authorize } from "@/modules/access";
import { Alert } from "@/ui/alert";
import { Button, buttonClass } from "@/ui/button";
import { PageHeader } from "@/ui/workspace";
import { ChannelBadge } from "../_lib/view";
import { CHANNELS } from "@/modules/messaging";
import styles from "../_lib/communication.module.css";
import { Input } from "@/ui/field";
import { CreateThreadForm } from "../_lib/forms";
import { requireMessagingStaff } from "../_lib/services";
import { MessagesDenied, stayLabel } from "../_lib/view";

export const metadata: Metadata = { title: "Nueva conversación" };

export default async function NewThreadPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; huesped?: string }>;
}) {
  const { actor, guests, channelModes } = await requireMessagingStaff();
  if (!authorize(actor, "messages.view")) return <MessagesDenied actor={actor} />;
  if (!authorize(actor, "messages.send")) {
    return (
      <Alert tone="error" title="Acción no permitida">
        Su rol no puede iniciar conversaciones en este hotel.
      </Alert>
    );
  }
  const { q, huesped } = await searchParams;
  const [search, guest, modes] = await Promise.all([
    q && q.trim().length >= 2 ? guests.searchGuests({ query: q, limit: 15 }) : null,
    huesped ? guests.getGuest(huesped) : null,
    channelModes(),
  ]);

  return (
    <div className={styles.formPage}>
      <PageHeader
        title="Nueva conversación"
        back={{ href: "/mensajes", label: "Mensajes" }}
        description="Crear una conversación no envía ningún mensaje. Elija el canal, vincule al huésped y prepare el borrador después."
      />
      <section className={styles.formSection} aria-labelledby="sender-heading">
        <h2 id="sender-heading" className="text-lg font-semibold">
          Disponibilidad de envío
        </h2>
        <ul className={styles.channelList}>
          {CHANNELS.map((channel) => (
            <li key={channel}>
              <ChannelBadge channel={channel} mode={modes[channel]} />
              {modes[channel].state === "unconfigured" ? <p>{modes[channel].message}</p> : null}
            </li>
          ))}
        </ul>
        <p className="text-sm text-stone-600">
          Puede crear una conversación para preparar un borrador aun cuando el envío no esté
          disponible. El destinatario y las restricciones se verifican antes de enviar.
        </p>
      </section>

      {guest && guest.status === "ok" ? (
        <section className={styles.formSection}>
          <p className="text-sm">
            Huésped:{" "}
            <span className="font-medium" data-testid="chosen-guest">
              {guest.data.fullName}
            </span>{" "}
            <Link href="/mensajes/nueva" className="text-xs underline">
              cambiar
            </Link>
          </p>
          <CreateThreadForm
            idempotencyKey={crypto.randomUUID()}
            guestId={guest.data.id}
            channelHint="La disponibilidad del envío se muestra arriba; crear solo inicia la conversación."
            stays={guest.data.stays.map((s) => ({
              reservationId: s.reservationId,
              label: stayLabel(s),
            }))}
          />
        </section>
      ) : (
        <section className={styles.formSection}>
          {guest ? <Alert tone="error">{guest.message}</Alert> : null}
          <form method="get" className={styles.wrapForm}>
            <label className="w-full text-sm">
              <span className="block text-xs text-stone-600">Buscar huésped</span>
              <Input name="q" defaultValue={q} placeholder="Nombre, correo o teléfono" />
            </label>
            <Button type="submit" variant="secondary">
              Buscar
            </Button>
          </form>
          {search?.status === "ok" ? (
            search.data.guests.length ? (
              <ul className="divide-y divide-stone-100" data-testid="guest-results">
                {search.data.guests.map((g) => (
                  <li key={g.id} className={styles.guestResult}>
                    <span>
                      {g.fullName}
                      {g.email ? <span className="text-stone-500"> · {g.email}</span> : null}
                    </span>
                    <Link
                      href={`/mensajes/nueva?huesped=${g.id}` as Route}
                      className={buttonClass("secondary")}
                    >
                      Elegir
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-stone-600">Sin resultados.</p>
            )
          ) : search ? (
            <Alert tone="error">{search.message}</Alert>
          ) : null}
        </section>
      )}
    </div>
  );
}
