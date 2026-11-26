import type { Metadata } from "next";
import Link from "next/link";
import { CHANNEL_LABELS, CHANNELS, OTA_CHANNELS } from "@/modules/property";
import { DataTableFrame, StateLabel } from "@/ui/workspace";
import { Alert } from "@/ui/alert";
import { ChannelAccountForm } from "../_lib/forms";
import { requireConfigPage } from "../_lib/services";
import { ConfigShell, Section, EditSection } from "../_lib/shell";

export const metadata: Metadata = { title: "Cuentas de canal · Configuración" };

const channels = CHANNELS.map((c) => ({ value: c, label: CHANNEL_LABELS[c] }));

export default async function ChannelsConfigPage({
  searchParams,
}: {
  searchParams: Promise<{ resultado?: string }>;
}) {
  const { config, allowed, actor } = await requireConfigPage("integrations.manage");
  const { resultado } = await searchParams;
  const all = allowed ? await config.listChannelAccounts() : [];
  const accounts = all?.filter((a) => !(OTA_CHANNELS as readonly string[]).includes(a.channel));
  const otaCount = (all?.length ?? 0) - (accounts?.length ?? 0);
  return (
    <ConfigShell
      current="/configuracion/canales"
      title={`Cuentas de canal · ${actor.property.name}`}
      description={
        <>
          Identidades de correo y WhatsApp de esta propiedad. Guarde solo referencias no secretas;
          las credenciales se configuran en el servidor. Booking.com y Expedia se administran en{" "}
          <Link href="/canales" className="text-brand-700 underline">
            Canales
          </Link>
          .
        </>
      }
      resultado={resultado}
      allowed={allowed}
      deniedMessage="Solo un propietario/a puede configurar las cuentas de canal."
    >
      {!accounts ? (
        <Alert tone="error">No se pudieron cargar las cuentas. Recargue la página.</Alert>
      ) : (
        <>
          <Alert tone="warning" title="Una cuenta guardada no es una conexión probada">
            La activación del registro no verifica credenciales, entrega de mensajes ni acceso al
            proveedor.
          </Alert>
          <Section title="Cuentas registradas">
            <DataTableFrame
              caption="Identidades de canal de esta propiedad"
              state={accounts.length === 0 ? <p>No hay cuentas registradas.</p> : undefined}
            >
              <thead>
                <tr>
                  <th scope="col">Canal / proveedor</th>
                  <th scope="col">Referencia</th>
                  <th scope="col">Remitente</th>
                  <th scope="col">Registro</th>
                </tr>
              </thead>
              <tbody>
                {accounts.map((account) => (
                  <tr key={account.id}>
                    <td>
                      {CHANNEL_LABELS[account.channel]}
                      <p className="text-xs text-stone-600">{account.provider}</p>
                    </td>
                    <td>{account.accountRef}</td>
                    <td>{account.address || "No registrado"}</td>
                    <td>
                      <StateLabel>{account.enabled ? "Activo" : "Inactivo"}</StateLabel>
                    </td>
                  </tr>
                ))}
              </tbody>
            </DataTableFrame>
          </Section>
          {accounts.length === 0 ? (
            <Alert>
              No hay cuentas de canal. Los envíos de esta propiedad quedarán como “no disponible”.
            </Alert>
          ) : null}
          <ul className="space-y-4" data-testid="channel-accounts">
            {accounts.map((account) => (
              <li key={account.id}>
                <EditSection
                  label={`Editar cuenta ${CHANNEL_LABELS[account.channel]} · ${account.accountRef}`}
                >
                  <ChannelAccountForm account={account} channels={channels} />
                </EditSection>
              </li>
            ))}
          </ul>
          {otaCount > 0 ? (
            <Alert>
              Esta propiedad tiene {otaCount} cuenta(s) de Booking.com o Expedia. Adminístrelas en{" "}
              <Link href="/canales" className="text-brand-700 underline">
                Canales
              </Link>
              .
            </Alert>
          ) : null}
          <Section title="Nueva cuenta">
            <ChannelAccountForm channels={channels} />
          </Section>
        </>
      )}
    </ConfigShell>
  );
}
