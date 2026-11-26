import type { Metadata } from "next";
import Link from "next/link";
import { addDays, formatLocalDate, localToday } from "@/contracts/dates";
import { authorize } from "@/modules/access";
import { PageHeader, RoomMarker } from "@/ui/workspace";
import styles from "../operations.module.css";
import { Alert } from "@/ui/alert";
import { buttonClass } from "@/ui/button";
import { BlockForm, ReleaseBlockForm } from "../_lib/forms";
import { OperationsDenied } from "../_lib/guard";
import { requireOperationsStaff } from "../_lib/services";

export const metadata: Metadata = { title: "Fuera de servicio" };

/** Blocks may last up to 366 nights; show everything active within that horizon. */
const BLOCK_HORIZON_NIGHTS = 732;

const RESULTS: Record<string, string> = {
  bloqueada: "Habitación puesta fuera de servicio para esas noches. La disponibilidad se ajustó.",
  liberada: "Período fuera de servicio liberado; el historial se conserva.",
  repetida: "Esta solicitud ya se había guardado; no se aplicó dos veces.",
};

export default async function BlocksPage({
  searchParams,
}: {
  searchParams: Promise<{ resultado?: string }>;
}) {
  const { actor, operations, loadRooms } = await requireOperationsStaff();
  if (!authorize(actor, "operations.manage")) return <OperationsDenied actor={actor} />;
  const { resultado } = await searchParams;
  const today = localToday(actor.property.timezone);
  const [rooms, blocks] = await Promise.all([
    loadRooms(),
    operations.listBlocks({ from: today, to: addDays(today, BLOCK_HORIZON_NIGHTS) }),
  ]);
  const canBlock = authorize(actor, "reservations.manage");

  return (
    <div className="max-w-5xl space-y-4">
      {resultado && RESULTS[resultado] ? (
        <Alert tone={resultado === "repetida" ? "info" : "success"}>
          <span data-testid="block-result">{RESULTS[resultado]}</span>
        </Alert>
      ) : null}
      <PageHeader
        title="Habitaciones fuera de servicio"
        eyebrow="OPERACIONES"
        back={{ href: "/operaciones", label: "Operaciones" }}
        description={`${actor.property.name} · Noches en ${actor.property.timezone}. El día final queda fuera del período bloqueado.`}
      />
      <section className={styles.surface}>
        <h2 className="font-semibold">Vigentes y próximos (dos años)</h2>
        {blocks.status !== "ok" ? (
          <Alert tone="error">{blocks.message}</Alert>
        ) : blocks.data.length === 0 ? (
          <p className="mt-1 text-stone-600">Ninguno.</p>
        ) : (
          <ul className={styles.blocks} data-testid="active-blocks">
            {blocks.data.map((b) => {
              const label = `Liberar ${b.roomCode} ${b.arrival}`;
              return (
                <li key={b.id} className="space-y-3" data-room={b.roomCode}>
                  <span>
                    <RoomMarker code={b.roomCode} />: {formatLocalDate(b.arrival)} →{" "}
                    {formatLocalDate(b.departure)} · {b.reason}
                  </span>
                  {canBlock ? (
                    <ReleaseBlockForm
                      blockId={b.id}
                      idempotencyKey={crypto.randomUUID()}
                      label={label}
                    />
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>
      <section className={styles.surface}>
        <h2 className="mb-3 text-sm font-semibold">Poner fuera de servicio</h2>
        {!canBlock ? (
          <Alert tone="error">Su rol no puede cambiar la disponibilidad de habitaciones.</Alert>
        ) : !rooms ? (
          <Alert tone="error">No se pudieron cargar las habitaciones.</Alert>
        ) : (
          <BlockForm idempotencyKey={crypto.randomUUID()} rooms={rooms} defaultArrival={today} />
        )}
        <p className="mt-2 text-xs text-stone-500">
          Si hay estadías en esas fechas, la operación se rechaza y se listan; ninguna reserva se
          cancela, mueve ni modifica automáticamente.
        </p>
      </section>
      <Link href="/operaciones" className={buttonClass("secondary")}>
        Volver a operaciones
      </Link>
    </div>
  );
}
