// Nestiz webhook intake: verify Nestiz-Signature (HMAC-SHA256 over "<t>.<raw body>", 5-minute
// tolerance), then ONLY enqueue booking events in the durable P13 inbox. No business write
// happens in the request; the worker applies the booking. Duplicates (same booking revision)
// are deduplicated by P13; the GET /bookings cursor remains the backstop.
import {
  createChannelService,
  createPostgresChannelRepository,
  type SqlPool,
} from "@/modules/channels";
import { NESTIZ_PROVIDER, type NestizConfig } from "./config";
import { nestizBookingSchema, verifyNestizSignature } from "./mapping";
import { enqueueNestizBooking } from "./sync";

export const NESTIZ_MAX_WEBHOOK_BYTES = 512 * 1024;

export interface NestizWebhookResponse {
  status: number;
  body: { status: "accepted" | "refused" | "pending" | "ignored"; code: string; message: string };
}

const TEXT: Record<string, string> = {
  accepted: "Evento recibido.",
  ignored: "Evento sin efecto en reservas; se ignora.",
  nestiz_unconfigured: "Nestiz no está configurado para recibir webhooks en esta instalación.",
  payload_too_large: "El contenido excede el tamaño permitido.",
  signature_invalid: "Firma ausente, vencida o no válida; la solicitud se rechazó.",
  payload_invalid: "El contenido no es un evento válido.",
  channel_store_unconfigured: "La cola de canales no está disponible; Nestiz debe reintentar.",
  account_unknown: "La cuenta de Nestiz no está habilitada en esta instalación.",
};

function respond(
  status: number,
  kind: NestizWebhookResponse["body"]["status"],
  code: string,
): NestizWebhookResponse {
  return { status, body: { status: kind, code, message: TEXT[code] ?? "Solicitud rechazada." } };
}

export async function receiveNestizWebhook(input: {
  config: NestizConfig;
  pool: SqlPool | null;
  rawBody: string;
  signature: string | null;
  now: Date;
}): Promise<NestizWebhookResponse> {
  const { config } = input;
  if (config.state !== "configured" || !config.webhookSecret) {
    return respond(503, "pending", "nestiz_unconfigured");
  }
  if (Buffer.byteLength(input.rawBody) > NESTIZ_MAX_WEBHOOK_BYTES) {
    return respond(413, "refused", "payload_too_large");
  }
  if (
    verifyNestizSignature(
      input.rawBody,
      input.signature,
      config.webhookSecret,
      input.now.getTime(),
    ) !== "ok"
  ) {
    return respond(401, "refused", "signature_invalid");
  }
  let event: { type?: unknown; mode?: unknown; data?: unknown };
  try {
    event = JSON.parse(input.rawBody);
  } catch {
    return respond(400, "refused", "payload_invalid");
  }
  if (event.mode !== undefined && event.mode !== "test") return respond(200, "ignored", "ignored");
  if (typeof event.type !== "string" || !event.type.startsWith("booking.")) {
    return respond(200, "ignored", "ignored");
  }
  const booking = nestizBookingSchema.safeParse(event.data);
  if (!booking.success) return respond(400, "refused", "payload_invalid");
  if (!input.pool) return respond(503, "pending", "channel_store_unconfigured");

  let propertyId: string | null = null;
  try {
    const { rows } = await input.pool.query(
      `select property_id from public.channel_accounts
        where provider = $1 and channel = $1 and enabled and account_ref = $2 limit 1`,
      [NESTIZ_PROVIDER, config.accountRef],
    );
    propertyId = (rows[0] as { property_id?: string } | undefined)?.property_id ?? null;
  } catch {
    return respond(503, "pending", "channel_store_unconfigured");
  }
  if (!propertyId) return respond(503, "pending", "account_unknown");

  const channels = createChannelService({
    repository: createPostgresChannelRepository(input.pool),
  });
  const stored = await enqueueNestizBooking(channels, {
    propertyId,
    accountRef: config.accountRef,
    booking: booking.data,
    receivedAt: input.now,
  });
  if (stored === "failed") return respond(503, "pending", "channel_store_unconfigured");
  return respond(
    200,
    stored === "skipped" ? "ignored" : "accepted",
    stored === "skipped" ? "ignored" : "accepted",
  );
}
