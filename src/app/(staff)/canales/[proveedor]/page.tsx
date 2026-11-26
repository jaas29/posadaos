import type { Metadata, Route } from "next";
import Link from "next/link";
import { authorize } from "@/modules/access";
import {
  ACCESS_STATES,
  ACCESS_STATE_LABELS,
  CONFLICT_KIND_LABELS,
  JOB_KIND_LABELS,
  JOB_STATE_LABELS,
  OTA_PROVIDER_LABELS,
  PROVIDER_ACCESS_NOTES,
  RUNTIME_MODE_LABEL,
  isOtaProvider,
  loadOtaStatus,
  needsAccess,
} from "@/modules/channels/ota";
import { createUserClient } from "@/platform/supabase/server";
import { PageHeader, SectionNav } from "@/ui/workspace";
import { styles } from "../../importar/_lib/workspace";
import { Alert } from "@/ui/alert";
import { Badge } from "@/ui/badge";
import { Button, buttonClass } from "@/ui/button";
import { Field, Input, Select } from "@/ui/field";
import { requireStaff } from "../../staff-context";
import {
  configureAccountAction,
  fullSyncAction,
  reconcileJobAction,
  removeMappingAction,
  resolveConflictAction,
  resumeParkedAction,
  retryJobAction,
  setMappingAction,
} from "../_lib/actions";

export const metadata: Metadata = { title: "Estado del canal" };

const RESULTS: Record<string, string> = {
  configuracion: "Configuración guardada. No se envió nada al canal.",
  mapeo: "Mapeo guardado. La próxima planificación publicará los cambios.",
  "mapeo-eliminado": "Mapeo eliminado.",
  sincronizacion:
    "Sincronización completa solicitada: la próxima planificación vuelve a publicar todo el inventario, tarifas y restricciones.",
  reanudado: "Trabajos en pausa reanudados. Sin acceso al canal volverán a quedar en pausa.",
  reintento: "Trabajo puesto de nuevo en cola.",
  conciliado: "Conciliación registrada.",
  "conflicto-aplicado": "La reserva del canal se aplicó y el conflicto quedó resuelto.",
  "conflicto-persiste":
    "El conflicto continúa (por ejemplo, sigue sin disponibilidad). No se creó nada.",
  "conflicto-descartado": "Conflicto descartado con el motivo indicado.",
};

function when(value: string | null | undefined, tz: string) {
  if (!value) return "Nunca";
  return new Intl.DateTimeFormat("es-CR", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: tz,
  }).format(new Date(value));
}

function ReasonInput({ id, placeholder }: { id: string; placeholder: string }) {
  return (
    <Input
      id={id}
      name="reason"
      required
      minLength={3}
      maxLength={500}
      placeholder={placeholder}
      aria-label="Motivo"
      className="max-w-xs"
    />
  );
}

export default async function ChannelStatusPage({
  params,
  searchParams,
}: {
  params: Promise<{ proveedor: string }>;
  searchParams: Promise<{ resultado?: string; error?: string }>;
}) {
  const [{ proveedor }, { resultado, error }] = await Promise.all([params, searchParams]);
  const { actor } = await requireStaff();
  if (!isOtaProvider(proveedor)) {
    return (
      <div className={styles.workspace}>
        <PageHeader
          title="Canal no disponible"
          back={{ href: "/canales" as Route, label: "Canales" }}
        />
        <Alert tone="error" title="Canal no disponible">
          Ese canal no existe.
        </Alert>
      </div>
    );
  }
  if (!authorize(actor, "integrations.manage")) {
    return (
      <div data-testid="channels-denied" className="max-w-2xl">
        <PageHeader title="Canales de venta" />
        <Alert tone="error" title="Acceso no permitido">
          Solo un propietario/a con permiso de integraciones puede ver y gestionar los canales.
        </Alert>
      </div>
    );
  }
  const provider = proveedor;
  const label = OTA_PROVIDER_LABELS[provider];
  const result = await loadOtaStatus(await createUserClient(), actor, provider);
  if (result.status !== "ok") {
    return (
      <div className={styles.workspace}>
        <PageHeader title={label} back={{ href: "/canales" as Route, label: "Canales" }} />
        <Alert tone="error" title="Estado no disponible">
          {result.message}
        </Alert>
      </div>
    );
  }
  const s = result.data;
  const tz = actor.property.timezone;
  const accessState = s.settings?.access_state ?? "unknown";
  const pending = needsAccess(accessState);
  const parked = s.attention.filter((j) => j.state === "parked").length;
  const typeName = new Map(s.roomTypes.map((t) => [t.id, t.name]));
  const planName = new Map(s.ratePlans.map((p) => [p.id, p.name]));

  return (
    <div className={styles.workspace} data-testid="channel-status" data-provider={provider}>
      <PageHeader
        title={label}
        eyebrow="CANALES / DIAGNÓSTICO"
        description="Revise el acceso registrado y los trabajos persistentes. Un resultado desconocido requiere conciliación antes de reenviar."
        back={{ href: "/canales" as Route, label: "Canales" }}
      />
      <div className="flex flex-wrap items-center gap-3">
        <span data-testid="access-badge" data-needs-access={pending ? "si" : "no"}>
          <Badge
            className={
              pending
                ? "border-amber-300 bg-amber-50 text-amber-900"
                : "border-sky-300 bg-sky-50 text-sky-900"
            }
          >
            {pending ? "Pendiente de acceso (needs-access)" : ACCESS_STATE_LABELS[accessState]}
          </Badge>
        </span>
        <Badge className="border-stone-300 bg-white text-stone-700">No certificado</Badge>
      </div>

      {resultado && RESULTS[resultado] ? (
        <div data-testid="channel-result">
          <Alert tone="success">{RESULTS[resultado]}</Alert>
        </div>
      ) : null}
      {error ? (
        <div data-testid="channel-error">
          <Alert tone="error" title="No se completó la acción">
            {error}
          </Alert>
        </div>
      ) : null}

      <SectionNav
        label="Diagnóstico del canal"
        items={[
          { href: "#estado" as Route, label: "Conexión" },
          { href: "#trabajos" as Route, label: "Trabajos" },
          { href: "#conflictos" as Route, label: "Conflictos" },
          { href: "#mapeo" as Route, label: "Mapeo" },
          { href: "#configuracion-avanzada" as Route, label: "Configuración avanzada" },
        ]}
      />
      <section aria-labelledby="estado" className="space-y-4 border-t border-stone-200 pt-6">
        <h2 id="estado" className="text-sm font-semibold text-stone-700">
          Estado de la conexión
        </h2>
        <div data-testid="runtime-state" data-state={s.runtime.state}>
          {s.runtime.state === "configured" ? (
            <Alert title={RUNTIME_MODE_LABEL}>
              Los envíos van solo al simulador local de {label} en este equipo. No es una conexión
              real ni certificada y no prueba acceso al proveedor.
            </Alert>
          ) : (
            <Alert title="Sin conexión al proveedor">{s.runtime.message}</Alert>
          )}
        </div>
        <p className="text-sm text-stone-600">{PROVIDER_ACCESS_NOTES[provider]}</p>
        <dl className="grid grid-cols-1 gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
          <dt className="text-stone-500">Estado de acceso registrado</dt>
          <dd data-testid="access-state">{ACCESS_STATE_LABELS[accessState] ?? accessState}</dd>
          <dt className="text-stone-500">Cuenta del canal (referencia, sin secretos)</dt>
          <dd data-testid="account-ref">
            {s.account
              ? `${s.account.account_ref} · ${s.account.enabled ? "habilitada" : "deshabilitada"}`
              : "Sin cuenta"}
          </dd>
          <dt className="text-stone-500">Última planificación de disponibilidad/tarifas</dt>
          <dd data-testid="last-plan">{when(s.settings?.last_ari_plan_at, tz)}</dd>
          <dt className="text-stone-500">Última publicación confirmada</dt>
          <dd data-testid="last-published">{when(s.lastPublishedAt, tz)}</dd>
          <dt className="text-stone-500">Última consulta de reservas y mensajes</dt>
          <dd data-testid="last-pull">
            {when(s.settings?.last_pull_at, tz)}
            {s.settings?.last_pull_code && s.settings.last_pull_code !== "ok"
              ? ` · falló (${s.settings.last_pull_code})`
              : ""}
          </dd>
        </dl>
      </section>

      <section aria-labelledby="trabajos" className="space-y-4 border-t border-stone-200 pt-6">
        <h2 id="trabajos" className="text-sm font-semibold text-stone-700">
          Trabajos del canal
        </h2>
        <p className="text-xs text-stone-600">
          Recuento de hasta 5.000 trabajos consultados; se muestran hasta 50 que requieren atención.
          Los conflictos abiertos también se limitan a 50. No es una garantía de cobertura completa
          del proveedor.
        </p>
        <ul className="flex flex-wrap gap-2 text-sm" data-testid="job-counts">
          {Object.keys(JOB_STATE_LABELS).map((state) => (
            <li key={state} data-state={state} data-count={s.counts[state] ?? 0}>
              <Badge>
                {JOB_STATE_LABELS[state]}: {s.counts[state] ?? 0}
              </Badge>
            </li>
          ))}
        </ul>
        {parked > 0 && s.account ? (
          <form
            action={resumeParkedAction}
            className="flex flex-wrap items-end gap-2"
            data-testid="resume-form"
          >
            <input type="hidden" name="provider" value={provider} />
            <input type="hidden" name="accountRef" value={s.account.account_ref} />
            <ReasonInput id="resume-reason" placeholder="Motivo para reanudar" />
            <Button type="submit" variant="secondary">
              Reanudar trabajos en pausa ({parked})
            </Button>
          </form>
        ) : null}
        <h3 className="text-sm font-semibold text-stone-700">Requieren atención</h3>
        {s.attention.length === 0 ? (
          <p className="text-sm text-stone-600" data-testid="attention-empty">
            Ningún trabajo requiere atención.
          </p>
        ) : (
          <ul className="space-y-2" data-testid="attention-list">
            {s.attention.map((j) => (
              <li
                key={j.id}
                className={styles.job}
                data-testid="attention-job"
                data-state={j.state}
              >
                <p>
                  <strong>{JOB_KIND_LABELS[j.kind] ?? j.kind}</strong> ·{" "}
                  {JOB_STATE_LABELS[j.state] ?? j.state} · intentos {j.attempts}/{j.max_attempts} ·{" "}
                  {when(j.updated_at, tz)}
                </p>
                {j.last_error_message ? (
                  <p className="text-stone-600">{j.last_error_message}</p>
                ) : null}
                {j.state === "needs_reconciliation" ? (
                  <div className="space-y-3">
                    <Alert tone="warning" title="Entrega desconocida · no reenviar automáticamente">
                      Confirme el resultado con el proveedor y registre la evidencia antes de
                      decidir un reenvío. Reintentar sin confirmar puede duplicar la entrega.
                    </Alert>
                    <form action={reconcileJobAction} className="flex flex-wrap items-end gap-2">
                      <input type="hidden" name="provider" value={provider} />
                      <input type="hidden" name="jobId" value={j.id} />
                      <Select
                        name="resolution"
                        aria-label="Resolución"
                        className="max-w-xs"
                        defaultValue=""
                      >
                        <option value="" disabled>
                          Resultado confirmado con el proveedor…
                        </option>
                        <option value="confirmed_delivered">Se entregó</option>
                        <option value="confirmed_not_delivered">No se entregó (reenviar)</option>
                        <option value="abandon">Abandonar</option>
                      </Select>
                      <ReasonInput id={`reconcile-${j.id}`} placeholder="Evidencia o motivo" />
                      <Button type="submit" variant="secondary">
                        Conciliar
                      </Button>
                    </form>
                  </div>
                ) : (
                  <form action={retryJobAction} className="flex flex-wrap items-end gap-2">
                    <input type="hidden" name="provider" value={provider} />
                    <input type="hidden" name="jobId" value={j.id} />
                    <ReasonInput id={`retry-${j.id}`} placeholder="Motivo del reintento" />
                    <Button type="submit" variant="secondary">
                      Reintentar
                    </Button>
                  </form>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="conflictos" className="space-y-4 border-t border-stone-200 pt-6">
        <h2 id="conflictos" className="text-sm font-semibold text-stone-700">
          Conflictos de reservas del canal
        </h2>
        {s.conflicts.length === 0 ? (
          <p className="text-sm text-stone-600" data-testid="conflicts-empty">
            No hay conflictos abiertos.
          </p>
        ) : (
          <ul className="space-y-2" data-testid="conflict-list">
            {s.conflicts.map((c) => {
              const guest = (c.event.guest as { fullName?: string } | undefined)?.fullName;
              const rooms =
                (c.event.rooms as { arrival?: string; departure?: string }[] | undefined) ?? [];
              return (
                <li
                  key={c.id}
                  className="space-y-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm"
                  data-testid="conflict"
                  data-kind={c.kind}
                >
                  <p className="font-semibold">
                    Reserva {c.external_reservation_id} · {CONFLICT_KIND_LABELS[c.kind] ?? c.kind}
                  </p>
                  <p>
                    {guest ? `Huésped (texto del canal): ${guest}. ` : ""}
                    {rooms.map((r) => `${r.arrival} → ${r.departure}`).join(", ")} · recibido{" "}
                    {c.occurrences} {c.occurrences === 1 ? "vez" : "veces"}
                  </p>
                  <form action={resolveConflictAction} className="flex flex-wrap items-end gap-2">
                    <input type="hidden" name="provider" value={provider} />
                    <input type="hidden" name="conflictId" value={c.id} />
                    <ReasonInput id={`conflict-${c.id}`} placeholder="Motivo" />
                    <Button type="submit" name="intent" value="retry" variant="secondary">
                      Reintentar aplicar
                    </Button>
                    <Button type="submit" name="intent" value="dismiss" variant="ghost">
                      Descartar
                    </Button>
                  </form>
                </li>
              );
            })}
          </ul>
        )}
        {s.recent.length ? (
          <>
            <h3 className="text-sm font-semibold text-stone-700">Reservas recientes del canal</h3>
            <ul className="space-y-1 text-sm" data-testid="recent-reservations">
              {s.recent.map((r) => (
                <li key={r.external_reservation_id}>
                  <Link href={`/reservas/${r.reservation_id}` as Route} className="underline">
                    {r.external_reservation_id}
                  </Link>{" "}
                  · {r.external_status} · {when(r.updated_at, tz)}
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </section>

      <section aria-labelledby="mapeo" className="space-y-4 border-t border-stone-200 pt-6">
        <h2 id="mapeo" className="text-sm font-semibold text-stone-700">
          Mapeo de habitaciones y tarifas
        </h2>
        {s.mappings.length === 0 ? (
          <p className="text-sm text-stone-600" data-testid="mappings-empty">
            Sin mapeos: no se publica disponibilidad ni tarifas y las reservas del canal quedan como
            conflicto «sin mapeo».
          </p>
        ) : (
          <ul className="space-y-1 text-sm" data-testid="mapping-list">
            {s.mappings.map((m) => (
              <li key={m.id} className="flex flex-wrap items-center gap-2">
                <span>
                  {typeName.get(m.room_type_id) ?? m.room_type_id} /{" "}
                  {planName.get(m.rate_plan_id) ?? m.rate_plan_id} →{" "}
                  <code>{m.external_room_id}</code> / <code>{m.external_rate_id}</code>
                </span>
                <form action={removeMappingAction}>
                  <input type="hidden" name="provider" value={provider} />
                  <input type="hidden" name="mappingId" value={m.id} />
                  <Button type="submit" variant="ghost">
                    Eliminar
                  </Button>
                </form>
              </li>
            ))}
          </ul>
        )}
        <details className={styles.disclosure}>
          <summary>Editar mapeo de productos</summary>{" "}
          <form
            action={setMappingAction}
            className="grid grid-cols-1 gap-3 sm:grid-cols-2"
            data-testid="mapping-form"
          >
            <input type="hidden" name="provider" value={provider} />
            <Field label="Tipo de habitación" htmlFor="map-room-type">
              <Select id="map-room-type" name="roomTypeId" required defaultValue="">
                <option value="" disabled>
                  Seleccione…
                </option>
                {s.roomTypes.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Plan de tarifas" htmlFor="map-rate-plan">
              <Select id="map-rate-plan" name="ratePlanId" required defaultValue="">
                <option value="" disabled>
                  {s.ratePlans.length ? "Seleccione…" : "No hay planes de tarifas"}
                </option>
                {s.ratePlans.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.currency})
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={`ID de habitación en ${label}`} htmlFor="map-ext-room">
              <Input id="map-ext-room" name="externalRoomId" required maxLength={64} />
            </Field>
            <Field label={`ID de tarifa en ${label}`} htmlFor="map-ext-rate">
              <Input id="map-ext-rate" name="externalRateId" required maxLength={64} />
            </Field>
            <div>
              <Button type="submit" variant="secondary">
                Guardar mapeo
              </Button>
            </div>
          </form>
        </details>
      </section>

      <details id="configuracion-avanzada" className={styles.disclosure}>
        <summary>Configuración avanzada y sincronización del canal</summary>
        <h2 id="config" className="text-sm font-semibold text-stone-700">
          Configuración (sin credenciales)
        </h2>
        <p className="text-sm text-stone-600">
          Aquí solo se registra la referencia de la cuenta y el estado del trámite de acceso. Las
          credenciales del proveedor nunca se guardan en la aplicación.
        </p>
        <form
          action={configureAccountAction}
          className="grid grid-cols-1 gap-3 sm:grid-cols-2"
          data-testid="config-form"
        >
          <input type="hidden" name="provider" value={provider} />
          <Field label="Referencia de cuenta del canal" htmlFor="cfg-account">
            <Input
              id="cfg-account"
              name="accountRef"
              defaultValue={s.account?.account_ref ?? ""}
              maxLength={100}
            />
          </Field>
          <Field
            label="Estado de acceso"
            htmlFor="cfg-access"
            hint="Registre solo lo que el proveedor confirmó por escrito."
          >
            <Select id="cfg-access" name="accessState" defaultValue={accessState}>
              {ACCESS_STATES.map((a) => (
                <option key={a} value={a}>
                  {ACCESS_STATE_LABELS[a]}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="Días a publicar" htmlFor="cfg-window">
            <Input
              id="cfg-window"
              name="ariWindowDays"
              type="number"
              min={1}
              max={730}
              defaultValue={s.settings?.ari_window_days ?? 365}
            />
          </Field>
          <Field label="Cuenta habilitada" htmlFor="cfg-enabled">
            <Select id="cfg-enabled" name="enabled" defaultValue={s.account?.enabled ? "si" : "no"}>
              <option value="si">Sí</option>
              <option value="no">No</option>
            </Select>
          </Field>
          <Field label="Motivo" htmlFor="cfg-reason">
            <Input id="cfg-reason" name="reason" required minLength={3} maxLength={500} />
          </Field>
          <div className="self-end">
            <Button type="submit" variant="secondary">
              Guardar configuración
            </Button>
          </div>
        </form>
        <form
          action={fullSyncAction}
          className="flex flex-wrap items-end gap-2"
          data-testid="full-sync-form"
        >
          <input type="hidden" name="provider" value={provider} />
          <ReasonInput id="sync-reason" placeholder="Motivo de la sincronización" />
          <Button type="submit" variant="secondary">
            Solicitar sincronización completa
          </Button>
        </form>
        <p className="text-xs text-stone-500">
          <Link
            href={("/mensajes?canal=" + provider) as Route}
            className={buttonClass("ghost", "px-0")}
          >
            Ver conversaciones de {label}
          </Link>
        </p>
      </details>
    </div>
  );
}
