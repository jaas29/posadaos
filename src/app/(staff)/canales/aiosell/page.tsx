import type { Metadata } from "next";
import Link from "next/link";
import { authorize } from "@/modules/access";
import { readAiosellConflicts, readAiosellStatus } from "@/modules/channels/aiosell/staff";
import {
  AIOSELL_CURRENCY,
  AIOSELL_LABEL,
  AIOSELL_PRODUCTS,
  AIOSELL_PROVIDER,
  readAiosellConfig,
} from "@/modules/channels/aiosell/config";
import { CONFLICT_KIND_LABELS } from "@/modules/channels/ota";
import { createUserClient } from "@/platform/supabase/server";
import { Alert } from "@/ui/alert";
import { Button, buttonClass } from "@/ui/button";
import { Field, Input, Select } from "@/ui/field";
import { PageHeader } from "@/ui/workspace";
import { styles } from "../../importar/_lib/workspace";
import { requireStaff } from "../../staff-context";
import { updateAiosell } from "./actions";

export const metadata: Metadata = { title: "Aiosell" };

const resultMessages: Record<string, string> = {
  guardado: "Cambio guardado.",
  motivo: "Indique un motivo de 3 a 500 caracteres.",
  datos: "Revise los datos y el par de códigos del sandbox.",
  denegado: "Se requiere permiso para gestionar integraciones.",
  configuracion: "Configure las variables del sandbox para habilitar la cuenta.",
  error: "No se pudo completar el cambio. Revise el estado y vuelva a intentarlo.",
};

export default async function AiosellPage({
  searchParams,
}: {
  searchParams: Promise<{ resultado?: string }>;
}) {
  const [{ actor }, { resultado }] = await Promise.all([requireStaff(), searchParams]);
  if (!authorize(actor, "reservations.view")) {
    return <Alert tone="error">Se requiere permiso para ver las reservas.</Alert>;
  }
  const client = await createUserClient();
  const propertyId = actor.property.id;
  const owner = authorize(actor, "integrations.manage");
  const config = readAiosellConfig();
  const [inbox, diagnostics] = await Promise.all([
    readAiosellConflicts(client, propertyId),
    owner
      ? Promise.all([
          readAiosellStatus(client, propertyId),
          client
            .from("ota_product_mappings")
            .select(
              "id, external_room_id, external_rate_id, room_types(name), rate_plans(name, currency)",
            )
            .eq("property_id", propertyId)
            .eq("provider", AIOSELL_PROVIDER)
            .order("created_at"),
          client
            .from("room_types")
            .select("id, name")
            .eq("property_id", propertyId)
            .eq("active", true)
            .order("name"),
          client
            .from("rate_plans")
            .select("id, name, currency")
            .eq("property_id", propertyId)
            .eq("active", true)
            .order("name"),
        ])
      : null,
  ]);
  const [summary, mappings, roomTypes, plans] = diagnostics ?? [];
  const formatter = new Intl.DateTimeFormat("es-CR", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: actor.property.timezone,
  });
  const when = (time: string | null | undefined) =>
    time ? formatter.format(new Date(time)) : "Nunca";
  const status = summary?.status;

  return (
    <div className={styles.workspace} data-testid="aiosell-detail">
      <PageHeader
        title={AIOSELL_LABEL}
        back={owner ? { href: "/canales", label: "Canales" } : { href: "/hoy", label: "Hoy" }}
        actions={
          actor.role === "owner" &&
          owner && (
            <Link href="/canales/aiosell/cambio" className={buttonClass("secondary")}>
              Ventana de cambio
            </Link>
          )
        }
      />
      {resultado && resultMessages[resultado] ? (
        <Alert tone={resultado === "guardado" ? "success" : "error"}>
          {resultMessages[resultado]}
        </Alert>
      ) : null}
      <section className="space-y-3" aria-labelledby="conflictos">
        <h2 id="conflictos" className="text-lg font-semibold">
          Conflictos abiertos
        </h2>
        {inbox.error ? (
          <Alert tone="error">No se pudieron consultar los conflictos.</Alert>
        ) : inbox.conflicts.length === 0 ? (
          <p>No hay conflictos abiertos.</p>
        ) : (
          <ul className="space-y-3">
            {inbox.conflicts.map((c) => {
              const ambiguous = c.detailCode === "aiosell_revision_ambiguous";
              return (
                <li
                  key={c.id}
                  className="space-y-3 rounded-card border border-stone-200 bg-white p-4"
                >
                  <h3 className="font-semibold">
                    {c.channel} · {c.bookingId}
                  </h3>
                  <p>
                    {ambiguous
                      ? "Cambios sin orden verificable. Compare con Aiosell y corrija la reserva en el calendario."
                      : (CONFLICT_KIND_LABELS[c.kind] ?? "Conflicto de reserva.")}{" "}
                    · {when(c.receivedAt)}
                  </p>
                  {c.rooms.length > 0 ? (
                    <ul className="text-sm">
                      {c.rooms.map((r, i) => (
                        <li key={i}>
                          {r.externalRoomId} / {r.externalRateId} · {r.arrival} → {r.departure}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {owner ? (
                    <form action={updateAiosell} className="space-y-2">
                      <input type="hidden" name="id" value={c.id} />
                      <Reason id={c.id} />
                      <div className="flex flex-wrap gap-2">
                        {!ambiguous ? (
                          <Button variant="secondary" name="action" value="retry" type="submit">
                            Reintentar aplicación
                          </Button>
                        ) : null}
                        <Button variant="secondary" name="action" value="dismiss" type="submit">
                          Cerrar conflicto
                        </Button>
                      </div>
                    </form>
                  ) : null}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {owner ? (
        <section
          className="space-y-4 border-t border-stone-200 pt-6"
          aria-labelledby="configuracion"
        >
          <h2 id="configuracion" className="text-lg font-semibold">
            Cuenta y sincronización
          </h2>
          {summary?.error ? (
            <Alert tone="error">No se pudo leer el estado de la cuenta.</Alert>
          ) : null}
          {config.state === "unconfigured" ? (
            <Alert title="Sandbox sin configurar">{config.message}</Alert>
          ) : null}
          {status ? (
            <>
              <dl className="grid max-w-xl grid-cols-2 gap-2 text-sm">
                <dt>Cuenta</dt>
                <dd>{status.enabled ? "Habilitada" : "Deshabilitada"}</dd>
                <dt>Último envío aceptado</dt>
                <dd>{when(status.lastPush)}</dd>
                <dt>Última reserva recibida</dt>
                <dd>{when(status.lastReceive)}</dd>
                <dt>Última consulta de reservas</dt>
                <dd>{when(status.lastPull)}</dd>
                <dt>Último error de consulta</dt>
                <dd>{status.pullError ?? "Ninguno"}</dd>
                <dt>Error de trabajo</dt>
                <dd>{status.jobError ?? "Ninguno"}</dd>
              </dl>
              {status.fixture ? (
                <form action={updateAiosell} className="max-w-md space-y-2">
                  <Reason id="account" />
                  <Button
                    type="submit"
                    name="action"
                    value={status.enabled ? "disable" : "enable"}
                    disabled={!status.enabled && config.state !== "configured"}
                    variant="secondary"
                  >
                    {status.enabled
                      ? "Deshabilitar cuenta"
                      : "Habilitar sandbox para esta propiedad ficticia"}
                  </Button>
                </form>
              ) : (
                <p>La conexión está disponible para propiedades ficticias.</p>
              )}
            </>
          ) : null}

          <h3 className="font-semibold">Mapeo de habitaciones y tarifas</h3>
          {mappings?.error || roomTypes?.error || plans?.error ? (
            <Alert tone="error">No se pudo leer la configuración de productos.</Alert>
          ) : null}
          {mappings?.data?.length ? (
            <ul className="space-y-3">
              {mappings.data.map((m) => (
                <li key={m.id} className="space-y-2">
                  <p>
                    {m.room_types?.name} / {m.rate_plans?.name} → {m.external_room_id} /{" "}
                    {m.external_rate_id}
                  </p>
                  {status?.fixture ? (
                    <form action={updateAiosell} className="max-w-md space-y-2">
                      <input type="hidden" name="id" value={m.id} />
                      <Reason id={m.id} />
                      <Button type="submit" variant="secondary" name="action" value="unmap">
                        Quitar mapeo
                      </Button>
                    </form>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <p>Sin mapeos registrados.</p>
          )}
          {status?.fixture && !!roomTypes?.data?.length && !!plans?.data?.length ? (
            <form action={updateAiosell} className="max-w-lg space-y-3">
              <p className="text-sm">
                El sandbox recibe precios en {AIOSELL_CURRENCY}. La ocupación incluida debe
                coincidir con el plan de Aiosell.
              </p>
              <Field label="Tipo de habitación" htmlFor="aiosell-room">
                <Select id="aiosell-room" name="roomTypeId" required>
                  {roomTypes.data.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Plan tarifario" htmlFor="aiosell-plan">
                <Select id="aiosell-plan" name="ratePlanId" required>
                  {plans.data.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} · {p.currency}
                    </option>
                  ))}
                </Select>
              </Field>
              <Field label="Habitación de Aiosell" htmlFor="aiosell-code">
                <Select id="aiosell-code" name="roomCode" required>
                  {Object.keys(AIOSELL_PRODUCTS).map((r) => (
                    <option key={r}>{r}</option>
                  ))}
                </Select>
              </Field>
              <Field label="Tarifa de Aiosell" htmlFor="aiosell-rate">
                <Select id="aiosell-rate" name="rateplanCode" required>
                  {Object.values(AIOSELL_PRODUCTS)
                    .flatMap((p) => Object.entries(p))
                    .map(([code, occupants]) => (
                      <option key={code} value={code}>
                        {code} · {occupants} huésped(es)
                      </option>
                    ))}
                </Select>
              </Field>
              <Reason id="map" />
              <Button type="submit" name="action" value="map">
                Guardar mapeo
              </Button>
            </form>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

function Reason({ id }: { id: string }) {
  const inputId = `aiosell-reason-${id}`;
  return (
    <Field label="Motivo" htmlFor={inputId}>
      <Input id={inputId} name="reason" required minLength={3} maxLength={500} />
    </Field>
  );
}
