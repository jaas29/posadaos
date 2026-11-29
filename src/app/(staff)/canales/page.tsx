import type { Metadata, Route } from "next";
import Link from "next/link";
import { authorize } from "@/modules/access";
import { AIOSELL_LABEL, readAiosellConfig } from "@/modules/channels/aiosell/config";
import { readAiosellStatus } from "@/modules/channels/aiosell/staff";
import {
  OTA_PROVIDERS,
  OTA_PROVIDER_LABELS,
  PROVIDER_ACCESS_NOTES,
  loadOtaStatus,
  needsAccess,
} from "@/modules/channels/ota";
import { NESTIZ_MODE_LABEL, readNestizConfig } from "@/modules/channels/nestiz/config";
import { readNestizStatus } from "@/modules/channels/nestiz/staff";
import { createUserClient } from "@/platform/supabase/server";
import { Alert } from "@/ui/alert";
import { PageHeader, StateLabel } from "@/ui/workspace";
import { buttonClass } from "@/ui/button";
import { styles } from "../importar/_lib/workspace";
import { requireStaff } from "../staff-context";

export const metadata: Metadata = { title: "Canales" };

export default async function ChannelsPage() {
  const { actor } = await requireStaff();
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
  const client = await createUserClient();
  const statuses = await Promise.all(OTA_PROVIDERS.map((p) => loadOtaStatus(client, actor, p)));
  const nestizConfig = readNestizConfig();
  const aiosellConfig = readAiosellConfig();
  const [{ status: n, error: nestizError }, { status: a, error: aiosellError }, worker] =
    await Promise.all([
      readNestizStatus(client, actor.property.id),
      readAiosellStatus(client, actor.property.id),
      client.rpc("online_worker_status", { p_property_id: actor.property.id }),
    ]);
  const online = worker.data as {
    last_success_at: string | null;
    backlog: number;
    attention: number;
    stale: boolean | null;
  } | null;
  const lastSuccess = online?.last_success_at;
  return (
    <div className={styles.workspace}>
      <PageHeader
        title="Canales de venta"
        eyebrow="INTEGRACIONES / DIAGNÓSTICO"
        description="Estado de acceso, trabajos y conflictos de Booking.com y Expedia. Estas conexiones son independientes de la carga de archivos de Cloudbeds."
        actions={
          <Link href={"/importar" as Route} className={buttonClass("secondary")}>
            Importar archivo de Cloudbeds
          </Link>
        }
      />
      <p className="text-sm text-stone-600">
        Ninguna conexión está certificada. Registrar acceso o habilitar una cuenta no confirma una
        conexión real. Booking.com y Expedia directos usan simuladores locales. Los gestores de
        canales tienen entornos de prueba separados.
      </p>
      <section
        className="space-y-2"
        aria-labelledby="online-worker-title"
        data-testid="online-worker"
      >
        <h2 id="online-worker-title" className="font-semibold">
          Trabajador en línea
        </h2>
        {worker.error || !online ? (
          <Alert tone="error">No se pudo consultar el trabajador en línea.</Alert>
        ) : (
          <>
            {!lastSuccess ? (
              <StateLabel tone="attention">Sin ejecuciones registradas</StateLabel>
            ) : null}
            {online.stale ? <StateLabel tone="attention">Sin ejecución reciente</StateLabel> : null}
            <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
              <dt>Último lote completado</dt>
              <dd>{formatInstant(lastSuccess, actor.property.timezone)}</dd>
              <dt>Trabajos en cola o en curso</dt>
              <dd>{online.backlog}</dd>
              <dt>Trabajos que requieren atención</dt>
              <dd>{online.attention}</dd>
            </dl>
          </>
        )}
      </section>
      <ul className={styles.providerList}>
        {OTA_PROVIDERS.map((provider, i) => {
          const s = statuses[i]!;
          const data = s.status === "ok" ? s.data : null;
          const attention = data ? data.attention.length : null;
          const conflicts = data ? data.conflicts.length : null;
          const pending = data ? !data.settings || needsAccess(data.settings.access_state) : false;
          return (
            <li key={provider} className={styles.provider} data-testid={`channel-card-${provider}`}>
              <div>
                <h2 className="font-semibold">{OTA_PROVIDER_LABELS[provider]}</h2>
                {pending ? <StateLabel tone="attention">Pendiente de acceso</StateLabel> : null}
                {data?.runtime.state === "configured" ? (
                  <StateLabel tone="information">Simulador local</StateLabel>
                ) : null}
              </div>
              <div className="space-y-3">
                <p className="text-sm text-stone-600">{PROVIDER_ACCESS_NOTES[provider]}</p>
                {s.status !== "ok" ? (
                  <Alert tone="error" title="No se pudo leer el estado">
                    {s.message} Los recuentos no están disponibles.
                  </Alert>
                ) : (
                  <>
                    <p className="text-sm">
                      Requieren atención (hasta 50): <strong>{attention}</strong> · Conflictos
                      abiertos (hasta 50): <strong>{conflicts}</strong>
                    </p>
                    {data?.runtime.state !== "configured" ? (
                      <p className="text-sm text-stone-600">{data?.runtime.message}</p>
                    ) : null}
                  </>
                )}
              </div>
              <Link href={`/canales/${provider}` as Route} className={buttonClass("secondary")}>
                Ver estado de {OTA_PROVIDER_LABELS[provider]}
              </Link>
            </li>
          );
        })}
        <li className={styles.provider} data-testid="channel-card-nestiz">
          <div>
            <h2 className="font-semibold">Nestiz (gestor de canales)</h2>
            {nestizConfig.state === "configured" ? (
              <StateLabel tone="information">{NESTIZ_MODE_LABEL}</StateLabel>
            ) : (
              <StateLabel tone="attention">No configurado</StateLabel>
            )}
          </div>
          <div className="space-y-3">
            <p className="text-sm text-stone-600">
              Prueba con Booking.com y Expedia simulados por Nestiz: nada llega a las plataformas
              reales y el gestor actual sigue conectado. El modo real no está habilitado.
            </p>
            {nestizConfig.state !== "configured" ? (
              <p className="text-sm text-stone-600">{nestizConfig.message}</p>
            ) : null}
            <Link href="/canales/nestiz" className={buttonClass("secondary")}>
              Ver estado y conflictos
            </Link>
            {nestizError ? (
              <Alert tone="error" title="No se pudo leer el estado de Nestiz">
                Los recuentos no están disponibles.
              </Alert>
            ) : (
              <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm" data-testid="nestiz-status">
                <dt>Cuenta</dt>
                <dd>
                  {n?.account ? (n.account.enabled ? "Habilitada" : "Deshabilitada") : "Sin cuenta"}
                </dd>
                <dt>Última lectura correcta</dt>
                <dd>{formatInstant(n?.sync?.last_pull_ok_at)}</dd>
                <dt>Último error</dt>
                <dd>{n?.sync?.last_error_code ?? "Ninguno"}</dd>
                <dt>Reservas recibidas</dt>
                <dd>{n?.sync?.bookings_received ?? 0}</dd>
                <dt>Tipos de habitación mapeados</dt>
                <dd>{n?.mappings ?? 0}</dd>
                <dt>Reservas propias reflejadas</dt>
                <dd>
                  {n?.mirrors?.synced ?? 0} de {n?.mirrors?.active ?? 0}
                  {n?.mirrors?.failed ? ` · ${n.mirrors.failed} con error` : ""}
                </dd>
                <dt>Conflictos abiertos</dt>
                <dd>{n?.open_conflicts ?? 0}</dd>
                <dt>Trabajos que requieren atención</dt>
                <dd>{n?.jobs_attention ?? 0}</dd>
                <dt>Última conciliación</dt>
                <dd>
                  {formatInstant(n?.sync?.last_reconcile_at)}
                  {n?.sync?.reconcile_mismatches
                    ? ` · ${n.sync.reconcile_mismatches} diferencias`
                    : ""}
                </dd>
              </dl>
            )}
          </div>
        </li>
        <li className={styles.provider} data-testid="channel-card-aiosell">
          <div>
            <h2 className="font-semibold">{AIOSELL_LABEL}</h2>
            <StateLabel
              tone={
                a?.enabled && aiosellConfig.state === "configured" ? "information" : "attention"
              }
            >
              {a?.enabled && aiosellConfig.state === "configured" ? "Habilitada" : "Deshabilitada"}
            </StateLabel>
          </div>
          <div className="space-y-3">
            {aiosellConfig.state === "unconfigured" ? (
              <p className="text-sm">{aiosellConfig.message}</p>
            ) : null}
            {aiosellError ? (
              <Alert tone="error">No se pudo consultar el estado de Aiosell.</Alert>
            ) : a ? (
              <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm">
                <dt>Último envío aceptado</dt>
                <dd>{formatInstant(a.lastPush)}</dd>
                <dt>Última reserva recibida</dt>
                <dd>{formatInstant(a.lastReceive)}</dd>
                <dt>Último error de consulta</dt>
                <dd>{a.pullError ?? "Ninguno"}</dd>
                <dt>Error de trabajo</dt>
                <dd>{a.jobError ?? "Ninguno"}</dd>
                <dt>Mapeos de habitación y tarifa</dt>
                <dd>{a.mappingCount}</dd>
              </dl>
            ) : null}
            <Link href="/canales/aiosell" className={buttonClass("secondary")}>
              Ver mapeos y conflictos de Aiosell
            </Link>
          </div>
        </li>
      </ul>
    </div>
  );
}

function formatInstant(value: string | null | undefined, timeZone = "America/Costa_Rica") {
  if (!value) return "Nunca";
  return new Intl.DateTimeFormat("es-CR", {
    dateStyle: "short",
    timeStyle: "short",
    timeZone,
  }).format(new Date(value));
}
