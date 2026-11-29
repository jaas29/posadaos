// Provider adapters and inbound handlers registered with the channel worker. Only explicitly
// configured providers are registered; everything else resolves to "unconfigured" and parks.
import {
  createStaticProviderRegistry,
  type InboundHandler,
  type ProviderRegistry,
  type SqlQueryable,
} from "@/modules/channels";
import {
  EMAIL_RECEIVED_KIND,
  createEmailAdapter,
  createEmailInboundHandler,
  createSmtpTransport,
  type EmailChannelConfig,
  type MailTransport,
} from "@/modules/email";
import {
  createWhatsAppAdapter,
  createWhatsAppInboundHandlers,
  type FetchLike,
  type WhatsAppConfig,
} from "@/modules/whatsapp";
import { resolvePaymentProvider, type PaymentConfig } from "@/modules/payments";
import { createOtaInboundHandlers, type OtaConnector } from "@/modules/channels/ota";
import { createNestizInboundHandlers } from "@/modules/channels/nestiz";
import { AIOSELL_PROVIDER } from "@/modules/channels/aiosell/config";
import {
  AIOSELL_BOOKING_KIND,
  createAiosellInboundHandler,
} from "@/modules/channels/aiosell/inbound";
import type { OutboundAdapter } from "@/modules/channels";

export interface WorkerWiring {
  providers: ProviderRegistry;
  inboundHandlers: Record<string, InboundHandler>;
  /** Log-safe description: provider and mode only, never hosts or credentials. */
  summary: string;
}

export function workerWiring(input: {
  email: EmailChannelConfig;
  /** Trusted connection for domain intake; null when the job store is unavailable. */
  sql: SqlQueryable | null;
  /** Test seam; defaults to a real SMTP transport from the configuration. */
  emailTransport?: MailTransport;
  /** P12 WhatsApp Cloud API; omitted = not registered (jobs park as unconfigured). */
  whatsapp?: WhatsAppConfig;
  /** Test seam for the Graph API HTTP client; defaults to global fetch. */
  whatsappFetch?: FetchLike;
  /** P08 payment processor (refund outbox). Omitted = no payment adapter (jobs park). */
  payments?: PaymentConfig;
  /** P14/P15: OTA connectors for configured runtimes only (local fake server). */
  otaConnectors?: readonly OtaConnector[];
  /** Nestiz adapter (test mode only); omitted = Nestiz jobs park as unconfigured. */
  nestizAdapter?: OutboundAdapter | null;
  aiosellAdapter?: OutboundAdapter | null;
}): WorkerWiring {
  const { email, sql, whatsapp } = input;
  const payment = input.payments ? resolvePaymentProvider(input.payments, sql) : null;
  const paymentAdapters =
    payment && input.payments?.state === "configured"
      ? [{ accountRef: input.payments.accountRef, adapter: payment.refundAdapter }]
      : [];
  const emailAdapters =
    email.state === "configured"
      ? [
          {
            accountRef: email.accountRef,
            adapter: createEmailAdapter({
              mode: email.mode,
              transport: input.emailTransport ?? createSmtpTransport(email.smtp),
            }),
          },
        ]
      : [];
  const whatsappAdapters =
    whatsapp?.state === "configured"
      ? [
          {
            accountRef: whatsapp.accountRef,
            adapter: createWhatsAppAdapter({ config: whatsapp, fetch: input.whatsappFetch }),
          },
        ]
      : [];
  // WhatsApp inbound items are only queued by a configured webhook; their handlers are
  // registered whenever the trusted connection exists so queued items still drain if the
  // sender configuration is later removed.
  const inboundHandlers: Record<string, InboundHandler> = sql
    ? {
        [EMAIL_RECEIVED_KIND]: createEmailInboundHandler(sql),
        ...(whatsapp ? createWhatsAppInboundHandlers(sql) : {}),
        ...createOtaInboundHandlers(sql),
        // Nestiz booking items are only queued by a configured sync/webhook; the handler
        // drains queued items even if the configuration is later removed.
        ...createNestizInboundHandlers(sql),
        ...(input.aiosellAdapter
          ? { [AIOSELL_BOOKING_KIND]: createAiosellInboundHandler(sql) }
          : {}),
      }
    : {};
  // OTA accounts are data (channel_accounts); outbound OTA jobs are only ever enqueued by SQL
  // for an enabled account, so a configured OTA runtime serves any account of its provider.
  const ota = input.otaConnectors ?? [];
  const otaAdapters = new Map<string, OutboundAdapter>(
    ota.map((c) => [c.provider as string, c.adapter]),
  );
  if (input.nestizAdapter) otaAdapters.set("nestiz", input.nestizAdapter);
  if (input.aiosellAdapter) otaAdapters.set(AIOSELL_PROVIDER, input.aiosellAdapter);
  const emailSummary =
    email.state === "configured"
      ? `correo=${email.mode}`
      : `correo=no configurado (${email.reason})`;
  const whatsappSummary = !whatsapp
    ? "whatsapp=no registrado"
    : whatsapp.state === "configured"
      ? `whatsapp=${whatsapp.mode}`
      : `whatsapp=no configurado (${whatsapp.reason})`;
  const paymentSummary =
    input.payments?.state === "configured"
      ? `pagos=${input.payments.provider} (${input.payments.mode})`
      : `pagos=no configurado${input.payments ? ` (${input.payments.reason})` : ""}`;
  const otaSummary = `ota=${ota.length ? ota.map((c) => `${c.provider}=simulador`).join(",") : "sin acceso (needs-access)"}; nestiz=${input.nestizAdapter ? "modo prueba (simulado)" : "no configurado"}`;
  const base = createStaticProviderRegistry([
    ...emailAdapters,
    ...whatsappAdapters,
    ...paymentAdapters,
  ]);
  return {
    providers: {
      resolve(provider, accountRef) {
        const adapter = otaAdapters.get(provider);
        return adapter ? { status: "available", adapter } : base.resolve(provider, accountRef);
      },
    },
    inboundHandlers,
    summary: `${emailSummary}; ${whatsappSummary}; ${paymentSummary}; ${otaSummary}; aiosell=${input.aiosellAdapter ? "sandbox compartido" : "no configurado"}`,
  };
}
