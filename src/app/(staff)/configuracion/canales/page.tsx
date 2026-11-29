import type { Metadata } from "next";
import Link from "next/link";
import { CHANNEL_LABELS, CHANNELS, OTA_CHANNELS } from "@/modules/property";
import { DataTableFrame, StateLabel } from "@/ui/workspace";
import { Alert } from "@/ui/alert";
import { emailSenderAllowed, GMAIL_FROM_MISMATCH, readEmailConfig } from "@/modules/email/config";
import { getLastEmailSend } from "@/modules/email/test-send";
import { ChannelAccountForm, EmailTestForm } from "../_lib/forms";
import { requireConfigPage } from "../_lib/services";
import { ConfigShell, Section, EditSection } from "../_lib/shell";
import { EmailSendStatus } from "./email-send-status";

export const metadata: Metadata = { title: "Cuentas de canal · Configuración" };

const channels = CHANNELS.map((c) => ({ value: c, label: CHANNEL_LABELS[c] }));

export default async function ChannelsConfigPage({
  searchParams,
}: {
  searchParams: Promise<{ resultado?: string; prueba?: string }>;
}) {
  const { config, allowed, actor, client } = await requireConfigPage("integrations.manage");
  const { resultado, prueba } = await searchParams;
  const isOwner = allowed && actor.role === "owner";
  const [all, lastSend] = await Promise.all([
    allowed ? config.listChannelAccounts() : [],
    isOwner ? getLastEmailSend(client, actor.property.id) : null,
  ]);
  const email = readEmailConfig();
  const sender =
    email.state === "configured"
      ? all?.find(
          (account) =>
            account.channel === "email" &&
            account.provider === "email" &&
            account.accountRef === email.accountRef &&
            account.enabled,
        )?.address
      : null;
  const senderMismatch = Boolean(
    sender && email.state === "configured" && !emailSenderAllowed(email.smtp, sender),
  );
  const ready = email.state === "configured" && sender && !senderMismatch;
  const emailStatus = ready
    ? email.mode === "local"
      ? "modo local"
      : "configurado"
    : "no configurado";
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
          {isOwner && lastSend ? (
            <Section title="Envío de correo">
              <p>
                <StateLabel>{`Correo: ${emailStatus}`}</StateLabel>
              </p>
              {email.state === "unconfigured" ? <p>{email.message}</p> : null}
              {email.state === "configured" && !sender ? (
                <p>
                  Agregue o active una cuenta de correo con proveedor <code>email</code> y
                  referencia <code>{email.accountRef}</code>.
                </p>
              ) : null}
              {senderMismatch ? <Alert tone="error">{GMAIL_FROM_MISMATCH}</Alert> : null}
              {ready && email.mode === "local" ? (
                <p>El correo se entrega al buzón de pruebas de este equipo.</p>
              ) : null}
              {ready && email.mode === "sandbox" ? (
                <p>Se usa el entorno de pruebas del proveedor.</p>
              ) : null}
              <EmailSendStatus {...lastSend} />
              {ready ? (
                <EmailTestForm
                  key={`${sender}:${prueba ?? ""}`}
                  sender={sender}
                  initialRequestId={crypto.randomUUID()}
                />
              ) : null}
            </Section>
          ) : null}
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
                    <td>
                      {account.address || "No registrado"}
                      {account.senderName ? (
                        <p className="text-xs text-stone-600">{account.senderName}</p>
                      ) : null}
                    </td>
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
            {accounts
              .filter((account) => isOwner || account.channel !== "email")
              .map((account) => (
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
            <ChannelAccountForm
              channels={
                isOwner ? channels : channels.filter((channel) => channel.value !== "email")
              }
            />
          </Section>
        </>
      )}
    </ConfigShell>
  );
}
