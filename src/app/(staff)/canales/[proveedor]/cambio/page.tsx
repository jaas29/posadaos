import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { authorize } from "@/modules/access";
import {
  switchProvider,
  switchStatus,
  type SwitchComparison,
  type SwitchItem,
} from "@/modules/channels/switch-matching";
import { formatMoney, scaleFor } from "@/modules/reporting/format";
import { createUserClient } from "@/platform/supabase/server";
import { Alert } from "@/ui/alert";
import { Button, buttonClass } from "@/ui/button";
import { Field, Input, Select } from "@/ui/field";
import { PageHeader, StateLabel } from "@/ui/workspace";
import { styles } from "../../../importar/_lib/workspace";
import { requireStaff } from "../../../staff-context";
import { changeSwitch } from "./actions";

export const metadata: Metadata = { title: "Cambio de gestor de canales" };

const labels = {
  linked: "Vinculadas",
  review: "Por revisar",
  created: "Creadas",
  conflict: "Conflictos",
  discarded: "Descartadas",
} as const;

const feedback: Record<string, string> = {
  started: "Ventana de cambio iniciada.",
  ended: "Ventana de cambio finalizada.",
  linked: "Reserva vinculada. Se conservaron los datos de PosadaOS.",
  created: "Reserva creada.",
  discarded: "Entrega descartada.",
  conflict: "No se pudo crear la reserva. Revise el conflicto en la página del proveedor.",
  switch_pending:
    "Hay reservas por revisar o entregas pendientes. Revise la lista y la cola del proveedor.",
  switch_start_unavailable:
    "Habilite la cuenta del proveedor y confirme que no haya otra ventana activa.",
  switch_review_changed: "La entrega cambió. Revise la versión actual antes de continuar.",
  switch_candidate_changed: "La reserva elegida ya no está disponible para vincular.",
  switch_booking_cancelled: "La entrega está cancelada y solo puede descartarse.",
  denegado: "Solo el propietario puede gestionar la ventana de cambio.",
  datos: "Revise la selección e indique un motivo de 3 a 500 caracteres.",
};

const differences: Record<string, string> = {
  name: "Nombre",
  dates: "Fechas",
  rooms: "Tipos o cantidad de habitaciones",
  occupancy: "Ocupación",
  physical: "Habitación física",
  amount: "Importe o moneda",
  origin: "Origen",
};

function Reason({ id }: { id: string }) {
  return (
    <Field htmlFor={id} label="Motivo">
      <Input id={id} name="reason" required minLength={3} maxLength={500} />
    </Field>
  );
}

function Comparison({
  booking,
  reference,
}: {
  booking: SwitchComparison;
  reference?: string | null;
}) {
  const { arrival, departure, adults, children, roomLabels, physicalRooms, totalMinor, currency } =
    booking;
  const total =
    currency && totalMinor
      ? formatMoney(BigInt(totalMinor).toString(), currency, scaleFor(currency, new Map()))
      : null;
  const fields = [
    ["Huésped", booking.name],
    ["Origen", booking.source],
    ...(reference ? [["Número de origen", reference]] : []),
    ["Llegada y salida", arrival && departure ? `${arrival} → ${departure}` : null],
    ["Tipo de habitación", roomLabels.join(", ")],
    ["Habitación física", physicalRooms.join(", ")],
    [
      "Ocupación",
      adults !== null && children !== null ? `${adults} adultos · ${children} niños` : null,
    ],
    ["Total informado", total],
  ];
  return (
    <dl className="space-y-1 text-sm">
      {fields.map(([label, value]) => (
        <div key={label} className="grid grid-cols-2 gap-2">
          <dt className="text-stone-600">{label}</dt>
          <dd className="break-words">{value || "Sin dato"}</dd>
        </div>
      ))}
    </dl>
  );
}

function BookingComparison({ item, preview = false }: { item: SwitchItem; preview?: boolean }) {
  const cancelled = item.incoming.status === "cancelled";
  const label = cancelled
    ? "Cancelada en el canal"
    : item.status === "review"
      ? item.candidates.length
        ? "Posibles coincidencias"
        : "Sin coincidencia"
      : preview
        ? item.status === "linked"
          ? "Match seguro"
          : "Sin candidato"
        : item.status === "linked"
          ? "Vinculada con diferencias"
          : labels[item.status];
  return (
    <>
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="font-semibold">{item.incoming.code}</h3>
        <StateLabel tone={item.status === "review" ? "attention" : "neutral"}>{label}</StateLabel>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <section className="space-y-2 rounded-control bg-stone-50 p-3">
          <h4 className="font-semibold">Entrega del canal</h4>
          <Comparison booking={item.incoming} />
        </section>
        <section className="space-y-3">
          <h4 className="font-semibold">Reservas en PosadaOS</h4>
          {item.candidates.length === 0 ? (
            <p className="text-sm text-stone-600">Sin reservas candidatas.</p>
          ) : (
            <ul className="space-y-2">
              {item.candidates.map((candidate) => (
                <li
                  key={candidate.id}
                  className="space-y-2 rounded-control border border-stone-200 p-3"
                >
                  <p className="font-medium">
                    {candidate.code} · {candidate.score} puntos
                  </p>
                  <Comparison booking={candidate} reference={candidate.sourceReference} />
                  {candidate.differences.length > 0 && (
                    <p className="text-sm font-medium text-attention">
                      Diferencias en{" "}
                      {candidate.differences.map((field) => differences[field] ?? field).join(", ")}
                      .
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </>
  );
}

export default async function SwitchPage({
  params,
  searchParams,
}: {
  params: Promise<{ proveedor: string }>;
  searchParams: Promise<{ resultado?: string; vista?: string }>;
}) {
  const [{ actor }, { proveedor }, { resultado, vista }] = await Promise.all([
    requireStaff(),
    params,
    searchParams,
  ]);
  const parsedProvider = switchProvider.safeParse(proveedor);
  if (!parsedProvider.success) notFound();
  const provider = parsedProvider.data;
  const name = provider === "aiosell" ? "Aiosell" : "Nestiz";
  const parent = `/canales/${provider}` as const;
  const path = `${parent}/cambio` as const;
  const header = <PageHeader title={`Cambio a ${name}`} back={{ href: parent, label: name }} />;
  if (actor.role !== "owner" || !authorize(actor, "integrations.manage"))
    return (
      <div className={styles.workspace}>
        {header}
        <Alert tone="error">{feedback.denegado}</Alert>
      </div>
    );

  const client = await createUserClient();
  const preview = vista === "previa";
  const result = await client.rpc("channel_switch_status", {
    p_property_id: actor.property.id,
    p_provider: provider,
    p_preview: preview,
  });
  const parsed = switchStatus.safeParse(result.data);
  if (result.error || !parsed.success)
    return (
      <div className={styles.workspace}>
        {header}
        <Alert tone="error">No se pudo consultar la ventana de cambio.</Alert>
      </div>
    );
  const state = parsed.data;
  const action = changeSwitch.bind(null, provider);

  return (
    <div className={styles.workspace}>
      {header}
      {resultado && (
        <Alert
          tone={
            ["started", "ended", "linked", "created", "discarded"].includes(resultado)
              ? "success"
              : "error"
          }
        >
          {feedback[resultado] ?? "No se pudo completar el cambio. Vuelva a intentarlo."}
        </Alert>
      )}
      <section
        aria-labelledby="estado-cambio"
        className="space-y-3 rounded-card border border-stone-200 bg-white p-4"
      >
        <h2 id="estado-cambio" className="text-lg font-semibold">
          Ventana de cambio
        </h2>
        <StateLabel tone={state.active ? "positive" : "neutral"}>
          {state.active ? "Activa" : state.endedAt ? "Finalizada" : "Sin iniciar"}
        </StateLabel>
        <dl className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          {Object.entries(labels).map(([key, label]) => (
            <div key={key} className="rounded-control bg-stone-50 p-3">
              <dt className="text-sm text-stone-600">{label}</dt>
              <dd className="text-xl font-semibold">{state.counts[key as keyof typeof labels]}</dd>
            </div>
          ))}
        </dl>
        {state.queued > 0 && (
          <p className="text-sm">
            {state.queued} entregas en la cola del proveedor requieren procesamiento o atención.
          </p>
        )}
        <form action={action} className="flex flex-wrap items-end gap-3">
          <input type="hidden" name="action" value={state.active ? "end" : "start"} />
          <Reason id="motivo-ventana" />
          <Button disabled={state.active && (state.counts.review > 0 || state.queued > 0)}>
            {state.active ? "Finalizar ventana" : "Iniciar ventana"}
          </Button>
          <Link href={`${path}?vista=previa`} className={buttonClass("secondary")}>
            Vista previa
          </Link>
        </form>
      </section>
      {preview && (
        <section aria-labelledby="previa-cambio" className="space-y-3">
          <h2 id="previa-cambio" className="text-lg font-semibold">
            Vista previa sin cambios
          </h2>
          <p className="text-sm text-stone-600">
            Incluye entregas recibidas en cola y conflictos abiertos. La creación depende de la
            disponibilidad y del mapeo.
          </p>
          {state.preview.length === 0 ? (
            <p>No hay entregas pendientes para comparar.</p>
          ) : (
            <ul className="space-y-3">
              {state.preview.map((item) => (
                <li
                  key={item.id}
                  className="space-y-3 rounded-card border border-stone-200 bg-white p-4"
                >
                  <BookingComparison item={item} preview />
                </li>
              ))}
            </ul>
          )}
        </section>
      )}
      <section aria-labelledby="revision-cambio" className="space-y-3">
        <h2 id="revision-cambio" className="text-lg font-semibold">
          Revisión de reservas
        </h2>
        {state.rows.length === 0 ? (
          <p>No hay reservas por revisar ni diferencias registradas.</p>
        ) : (
          <ul className="space-y-3">
            {state.rows.map((item) => (
              <li
                key={item.id}
                className="space-y-3 rounded-card border border-stone-200 bg-white p-4"
              >
                <BookingComparison item={item} />
                {item.conflict && (
                  <Link href={`${parent}#conflictos`} className="text-sm text-brand-700 underline">
                    Ver conflictos en {name}
                  </Link>
                )}
                {state.active && item.status === "review" && (
                  <form action={action} className="space-y-3">
                    <input type="hidden" name="booking" value={item.id} />
                    <input type="hidden" name="token" value={item.token} />
                    <Reason id={`motivo-${item.id}`} />
                    {item.incoming.status !== "cancelled" && item.candidates.length > 0 && (
                      <Field htmlFor={`reserva-${item.id}`} label="Reserva para vincular">
                        <Select
                          id={`reserva-${item.id}`}
                          name="reservation"
                          defaultValue={item.candidates.length === 1 ? item.candidates[0]?.id : ""}
                        >
                          <option value="">Seleccione una reserva</option>
                          {item.candidates.map((candidate) => (
                            <option value={candidate.id} key={candidate.id}>
                              {candidate.code} · {candidate.name}
                            </option>
                          ))}
                        </Select>
                      </Field>
                    )}
                    <div className="flex flex-wrap gap-2">
                      {item.incoming.status !== "cancelled" && (
                        <>
                          {item.candidates.length > 0 && (
                            <Button name="action" value="link">
                              Vincular con esta reserva
                            </Button>
                          )}
                          <Button variant="secondary" name="action" value="create">
                            Crear como nueva
                          </Button>
                        </>
                      )}
                      <Button variant="secondary" name="action" value="discard">
                        Descartar (ya cancelada)
                      </Button>
                    </div>
                  </form>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
