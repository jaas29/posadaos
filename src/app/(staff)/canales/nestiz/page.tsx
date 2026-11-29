import type { Metadata, Route } from "next";
import Link from "next/link";
import { isLocalDate } from "@/contracts/dates";
import { authorize } from "@/modules/access";
import { readNestizConfig } from "@/modules/channels/nestiz/config";
import { currencyScale, platformLabel } from "@/modules/channels/nestiz/mapping";
import { readNestizStatus, type NestizConflict } from "@/modules/channels/nestiz/staff";
import { CONFLICT_KIND_LABELS, JOB_STATE_LABELS } from "@/modules/channels/ota";
import { formatMoney } from "@/modules/reporting/format";
import { createUserClient } from "@/platform/supabase/server";
import { Alert } from "@/ui/alert";
import { Button, buttonClass } from "@/ui/button";
import { Field, Input } from "@/ui/field";
import { PageHeader, StateLabel } from "@/ui/workspace";
import { styles } from "../../importar/_lib/workspace";
import { requireStaff } from "../../staff-context";
import { resolveNestizConflict } from "./actions";
import { CutoverForm } from "./cutover-form";

export const metadata: Metadata = { title: "Nestiz" };

const sectionClass = "space-y-4 border-t border-stone-200 pt-6";
const headingClass = "text-lg font-semibold text-stone-900";

export default async function NestizDetail({
  searchParams,
}: {
  searchParams: Promise<{ resultado?: string }>;
}) {
  const [{ actor }, { resultado }] = await Promise.all([requireStaff(), searchParams]);
  if (!authorize(actor, "reservations.view")) {
    return (
      <Alert tone="error" title="Acceso no permitido">
        Se requiere permiso para ver reservas.
      </Alert>
    );
  }
  const owner = actor.role === "owner" && authorize(actor, "integrations.manage");
  const propertyId = actor.property.id;
  const client = await createUserClient();
  const [conflicts, diagnostics] = await Promise.all([
    client.rpc("nestiz_open_conflicts", { p_property_id: propertyId }),
    owner
      ? Promise.all([
          readNestizStatus(client, propertyId),
          client
            .from("ota_product_mappings")
            .select("id, external_room_id, room_types(name)")
            .eq("property_id", propertyId)
            .eq("provider", "nestiz")
            .order("created_at"),
          client
            .from("channel_jobs")
            .select("id, kind, state, last_error_code, updated_at")
            .eq("property_id", propertyId)
            .eq("provider", "nestiz")
            .in("state", ["failed", "exhausted", "needs_reconciliation", "parked"])
            .order("updated_at", { ascending: false })
            .limit(10),
        ])
      : null,
  ]);
  const rows = (conflicts.data as unknown as NestizConflict[] | null) ?? [];
  const formatter = new Intl.DateTimeFormat("es-CR", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: actor.property.timezone,
  });
  const when = (date: string | null | undefined) =>
    date ? formatter.format(new Date(date)) : "Nunca";
  const config = readNestizConfig();
  const [summary, mappings, jobs] = diagnostics ?? [];
  const sync = summary?.status?.sync;

  return (
    <div className={styles.workspace} data-testid="nestiz-detail">
      <PageHeader
        title="Nestiz"
        back={owner ? { href: "/canales", label: "Canales" } : { href: "/hoy", label: "Hoy" }}
        actions={
          owner && (
            <Link href="/canales/nestiz/cambio" className={buttonClass("secondary")}>
              Ventana de cambio
            </Link>
          )
        }
      />
      <div>
        <StateLabel tone="information">modo prueba (simulado)</StateLabel>
      </div>

      <section aria-labelledby="conflictos" className={sectionClass}>
        <h2 id="conflictos" className={headingClass}>
          Conflictos abiertos
        </h2>
        {resultado === "resuelto" ? (
          <Alert tone="success">Conflicto marcado como resuelto.</Alert>
        ) : null}
        {resultado && resultado !== "resuelto" ? (
          <Alert tone="error">
            {resultado === "motivo"
              ? "Indique un motivo de 3 a 500 caracteres."
              : "No se pudo marcar el conflicto como resuelto. Actualice la página e intente de nuevo."}
          </Alert>
        ) : null}
        {conflicts.error ? (
          <Alert tone="error">No se pudieron consultar los conflictos de Nestiz.</Alert>
        ) : null}
        {!conflicts.error && !rows.length ? <p>No hay conflictos abiertos.</p> : null}
        {rows.length ? (
          <ul className="space-y-3">
            {rows.map((conflict) => {
              const dates = conflict.rooms
                .map((room) => room.arrival)
                .filter(isLocalDate)
                .sort();
              const start = dates[0];
              const end = conflict.rooms
                .map((room) => room.departure)
                .filter(isLocalDate)
                .sort()
                .at(-1);
              const calendar =
                start && end && start < end
                  ? `/calendario?desde=${start}&dias=${Math.max(7, Math.min(30, Math.round((Date.parse(end) - Date.parse(start)) / 86_400_000)))}`
                  : "/calendario";
              const amount =
                conflict.totalMinor &&
                /^-?\d+$/.test(conflict.totalMinor) &&
                conflict.currency &&
                /^[A-Z]{3}$/.test(conflict.currency)
                  ? formatMoney(
                      conflict.totalMinor,
                      conflict.currency,
                      currencyScale(conflict.currency),
                    )
                  : "Sin dato";
              return (
                <li
                  key={conflict.id}
                  className="space-y-3 rounded-card border border-stone-200 bg-white p-4"
                >
                  <h3 className="font-semibold">
                    {conflict.origin ? platformLabel(conflict.origin) : "OTA"} ·{" "}
                    {conflict.code ?? conflict.externalId}
                  </h3>
                  <p className="text-sm font-medium">
                    {conflict.kind === "overbooking"
                      ? "Sobreventa: no hay disponibilidad."
                      : (CONFLICT_KIND_LABELS[conflict.kind] ?? "Conflicto de reserva.")}
                  </p>
                  <p className="text-sm">
                    Recibida {when(conflict.receivedAt)} · Importe {amount}
                  </p>
                  {conflict.rooms.length ? (
                    <ul className="list-disc space-y-1 pl-5 text-sm">
                      {conflict.rooms.map((room, index) => (
                        <li key={index}>
                          {room.roomType ?? `Sin mapeo (${room.listing})`} · {room.arrival} a{" "}
                          {room.departure} · {room.adults}{" "}
                          {room.adults === 1 ? "adulto" : "adultos"}, {room.children}{" "}
                          {room.children === 1 ? "niño" : "niños"}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  <div className="flex flex-wrap items-end gap-3">
                    <Link href={calendar as Route} className={buttonClass("secondary")}>
                      Ver calendario
                    </Link>
                    {owner ? (
                      <form
                        action={resolveNestizConflict}
                        className="flex flex-wrap items-end gap-2"
                      >
                        <input type="hidden" name="conflictId" value={conflict.id} />
                        <Field label="Motivo de resolución" htmlFor={`reason-${conflict.id}`}>
                          <Input
                            id={`reason-${conflict.id}`}
                            name="reason"
                            required
                            minLength={3}
                            maxLength={500}
                            placeholder="P. ej., huésped reubicado"
                          />
                        </Field>
                        <Button variant="secondary" type="submit">
                          Marcar como resuelta
                        </Button>
                      </form>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        ) : null}
      </section>

      {owner ? (
        <>
          <section aria-labelledby="estado" className={sectionClass}>
            <h2 id="estado" className={headingClass}>
              Estado de la conexión
            </h2>
            {config.state !== "configured" ? <Alert>{config.message}</Alert> : null}
            {summary?.error ? (
              <Alert tone="error">No se pudo consultar el estado de Nestiz.</Alert>
            ) : (
              <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
                <dt>Última consulta</dt>
                <dd>{when(sync?.last_pull_at)}</dd>
                <dt>Última consulta correcta</dt>
                <dd>{when(sync?.last_pull_ok_at)}</dd>
                <dt>Último error de consulta</dt>
                <dd>{sync?.last_error_code ?? "Ninguno"}</dd>
                <dt>Espejos directos confirmados</dt>
                <dd>{summary?.status?.mirrors?.synced ?? 0}</dd>
              </dl>
            )}
            {jobs?.error ? (
              <Alert tone="error">No se pudieron consultar los errores de envío.</Alert>
            ) : null}
            {jobs?.data?.length ? (
              <>
                <h3 className="font-semibold">Trabajos recientes que requieren atención</h3>
                <ul className="space-y-1 text-sm">
                  {jobs.data.map((job) => (
                    <li key={job.id}>
                      {when(job.updated_at)} · {JOB_STATE_LABELS[job.state]} ·{" "}
                      {job.last_error_code ?? job.kind}
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </section>
          <section aria-labelledby="mapeo" className={sectionClass}>
            <h2 id="mapeo" className={headingClass}>
              Mapeo de habitaciones
            </h2>
            {mappings?.error ? (
              <Alert tone="error">No se pudo consultar el mapeo.</Alert>
            ) : mappings?.data?.length ? (
              <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
                {mappings.data.map((row) => (
                  <div key={row.id} className="contents">
                    <dt>{row.room_types?.name}</dt>
                    <dd>{row.external_room_id}</dd>
                  </div>
                ))}
              </dl>
            ) : (
              <p>No hay tipos de habitación mapeados.</p>
            )}
          </section>
          <section aria-labelledby="cambio" className={sectionClass}>
            <h2 id="cambio" className={headingClass}>
              Preparar cambio a Nestiz
            </h2>
            <p className="text-sm">
              Vincule las reservas activas que Nestiz ya conoce y refleje las demás en el entorno de
              prueba.
            </p>
            {config.state === "configured" ? (
              <CutoverForm />
            ) : (
              <p className="text-sm">
                La vista previa requiere una conexión de prueba configurada.
              </p>
            )}
          </section>
        </>
      ) : null}
    </div>
  );
}
