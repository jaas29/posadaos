import type { Metadata } from "next";
import { RecordHeader, RoomMarker, StateLabel, DataTableFrame } from "@/ui/workspace";
import { SourceNotice } from "@/ui/source-notice";
import { isMirrorStale } from "../../hoy/_lib/read-health";
import { notFound } from "next/navigation";
import { authorize } from "@/modules/access";
import { createCloudbedsService, mirrorBalances } from "@/modules/cloudbeds";
import { formatMinor } from "@/modules/rates/money-format";
import { createUserClient } from "@/platform/supabase/server";
import { Alert } from "@/ui/alert";
import { requireStaff } from "../../staff-context";

export const metadata: Metadata = { title: "Reserva de Cloudbeds" };

const STATUS: Record<string, string> = {
  not_confirmed: "Sin confirmar",
  confirmed: "Confirmada",
  canceled: "Cancelada",
  checked_in: "En casa",
  checked_out: "Salió",
  no_show: "No se presentó",
};

export default async function CloudbedsReservationPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { actor } = await requireStaff();
  if (!authorize(actor, "reservations.view")) notFound();
  const { id } = await params;
  const result = await createCloudbedsService(await createUserClient(), actor).getMirrorReservation(
    id,
  );
  if (result.status !== "ok")
    return (
      <Alert tone="error" title="No se pudo leer la reserva">
        {result.message}
      </Alert>
    );
  const rows = result.data;
  const first = rows[0];
  if (!first) notFound();
  const balance = mirrorBalances(rows).get(id);

  return (
    <div className="min-w-0 space-y-5">
      <RecordHeader
        title={first.guest_name}
        eyebrow="REGISTRO DE CLOUDBEDS"
        back={{ href: "/hoy", label: "Volver a Hoy" }}
        reference={`Cloudbeds · ${first.cloudbeds_id}`}
        status={<StateLabel>{STATUS[first.status] ?? first.status}</StateLabel>}
      />
      <SourceNotice
        source={{
          kind: "mirror",
          label: "Copia API de Cloudbeds",
          asOf: first.synced_at
            ? new Intl.DateTimeFormat("es-CR", {
                dateStyle: "medium",
                timeStyle: "short",
                timeZone: actor.property.timezone,
              }).format(new Date(first.synced_at))
            : null,
          asOfLabel: "Lectura de la API",
        }}
        coverage="unknown"
        description="Registro guardado; abrir esta página no consulta la API. No es un archivo de exportación ni disponibilidad actual."
      />
      {rows.some((r) => isMirrorStale(r.synced_at ?? null, true)) ? (
        <Alert title="Copia desactualizada o sin verificar">
          Confirme los datos actuales en Cloudbeds antes de actuar.
        </Alert>
      ) : null}
      <Alert title="Solo lectura">
        Esta reserva es una copia. Cualquier cambio se hace en Cloudbeds; una nueva lectura API
        autorizada es necesaria para actualizar esta evidencia.
      </Alert>
      <dl className="grid gap-5 border-y border-stone-200 bg-white p-5 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-stone-600">Estado</dt>
          <dd className="font-semibold break-words">{STATUS[first.status] ?? first.status}</dd>
        </div>
        <div>
          <dt className="text-stone-600">Origen</dt>
          <dd className="font-semibold break-words">{first.source_name ?? "Sin dato"}</dd>
        </div>
        <div>
          <dt className="text-stone-600">Saldo en Cloudbeds</dt>
          <dd className="font-semibold break-words">
            {balance
              ? formatMinor(balance.amountMinor, balance.currency)
              : "Saldo desconocido o moneda sin verificar"}
          </dd>
          {!balance ? (
            <dd className="mt-1 text-xs text-stone-600">
              Evidencia sin verificar: {first.source_currency ?? "moneda desconocida"}{" "}
              {first.balance_source ?? "saldo desconocido"}. No usar para cobros.
            </dd>
          ) : null}
        </div>
      </dl>
      <section aria-labelledby="mirror-rooms">
        <h2 id="mirror-rooms" className="mb-3 text-base font-semibold">
          Habitaciones · tramos de la fuente
        </h2>
        <DataTableFrame caption="Habitaciones y fechas registradas en Cloudbeds">
          <thead>
            <tr>
              <th scope="col">Habitación en la fuente</th>
              <th scope="col">Llegada → salida</th>
              <th scope="col">Personas</th>
              <th scope="col">Referencia / modificación de origen</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.sub_reservation_id}>
                <td>
                  <RoomMarker code={r.room_name} label={r.room_type_name ?? undefined} />
                  <p className="mt-1 text-xs text-stone-600">
                    {r.room_type_name ?? "Tipo desconocido"}
                    {r.room_canceled ? " · cancelada" : ""}
                  </p>
                  <p className="text-xs text-stone-600">
                    Nombre de origen; no confirma correspondencia local.
                  </p>
                </td>
                <td>
                  {r.arrival} → {r.departure}
                </td>
                <td>
                  {r.adults + r.children} {r.adults + r.children === 1 ? "persona" : "personas"}
                </td>
                <td className="break-all">
                  {r.sub_reservation_id}
                  <p className="text-xs text-stone-600">{r.date_modified || "Fecha desconocida"}</p>
                </td>
              </tr>
            ))}
          </tbody>
        </DataTableFrame>
      </section>
    </div>
  );
}
