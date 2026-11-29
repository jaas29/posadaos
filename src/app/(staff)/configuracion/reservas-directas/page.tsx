import type { Metadata } from "next";
import { ownerConfigSchema } from "@/modules/direct-booking/contracts";
import { Alert } from "@/ui/alert";
import { StateLabel } from "@/ui/workspace";
import { requireConfigPage } from "../_lib/services";
import { ConfigShell, Section } from "../_lib/shell";
import { BookingSettingsForm, CopyValue } from "./settings-form";

export const metadata: Metadata = { title: "Reservas directas · Configuración" };
const path = "/configuracion/reservas-directas";

function bookingOrigin() {
  const raw =
    process.env.POSADA_PUBLIC_BOOKING_ORIGIN?.trim() ||
    process.env.URL ||
    ((process.env.POSADA_ENV_MODE ?? "local") === "local"
      ? `http://127.0.0.1:${Number(process.env.POSADA_APP_PORT ?? 3100)}`
      : "");
  try {
    const url = new URL(raw);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (
      url.username ||
      url.password ||
      !(url.protocol === "https:" || (local && url.protocol === "http:"))
    )
      return null;
    return url.origin;
  } catch {
    return null;
  }
}

export default async function DirectBookingSettings({
  searchParams,
}: {
  searchParams: Promise<{ guardado?: string }>;
}) {
  const { actor, client } = await requireConfigPage("property.configure");
  const { guardado } = await searchParams;
  const allowed = actor.role === "owner";
  const result = allowed
    ? await client.rpc("read_direct_booking_settings", { p_property_id: actor.property.id })
    : null;
  const data = ownerConfigSchema.safeParse(result?.data);
  const origin = bookingOrigin();
  const url = origin ? `${origin}/reservar/${actor.property.slug}` : null;
  const enabled =
    data.success &&
    data.data.settings?.enabled &&
    data.data.mode === "posadaos" &&
    actor.property.defaultCurrency === "CRC";
  return (
    <ConfigShell
      current={path}
      title="Reservas directas"
      description="Publique el enlace de reservas de su propiedad con disponibilidad y tarifas de PosadaOS."
      allowed={allowed}
      deniedMessage="Solo el propietario de esta propiedad puede configurar reservas directas."
    >
      <Alert title="Cloudbeds y los canales externos">
        Las reservas de esta página se guardan únicamente en PosadaOS. Cloudbeds y las OTA seguirán
        mostrando su propio inventario hasta que se coordine su actualización. Mantenga el enlace
        desactivado mientras Cloudbeds gestione las reservas y la disponibilidad.
      </Alert>
      {guardado === "1" && data.success ? (
        <Alert tone="success">Configuración de reservas directas guardada.</Alert>
      ) : null}
      {!data.success ? (
        <Alert tone="error">No se pudo cargar la configuración de reservas directas.</Alert>
      ) : (
        <>
          <StateLabel tone={enabled ? "positive" : "neutral"}>
            {enabled ? "Página habilitada" : "Página cerrada"}
          </StateLabel>
          {data.data.mode === "cloudbeds" ? (
            <Alert>
              PosadaOS está en modo acompañante de Cloudbeds. La página pública permanece cerrada.
            </Alert>
          ) : null}
          {actor.property.defaultCurrency !== "CRC" ? (
            <Alert>La venta web requiere que la moneda base de esta propiedad sea CRC.</Alert>
          ) : null}
          <BookingSettingsForm value={data.data} />
          <Section title="Enlace y botón del sitio web">
            {url ? (
              <>
                <CopyValue label="Enlace público" id="booking-link" value={url} />
                <CopyValue
                  label="Código HTML"
                  id="booking-snippet"
                  multiline
                  value={`<a href="${url}">Reservar</a>`}
                />
              </>
            ) : (
              <p>
                Configure POSADA_PUBLIC_BOOKING_ORIGIN con el dominio público de PosadaOS para
                generar el enlace y el botón.
              </p>
            )}
          </Section>
        </>
      )}
    </ConfigShell>
  );
}
