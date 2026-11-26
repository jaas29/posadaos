// WhatsApp webhook processing (P12), independent of the HTTP framework so it can be tested
// directly. POST order: configuration → size → signature (raw bytes, constant time) → JSON →
// normalization → trusted account→property mapping (channel_accounts) → durable P13 inbox jobs.
// Nothing is stored before the signature is verified, and jobs hold only minimized data.
//
// ASSUMED (unverified): Meta retries a delivery that does not get HTTP 200, and accepts any 200
// body. A refused or failed request therefore answers non-200 so the provider can retry, and
// duplicate redeliveries are idempotent (inbox dedupe by the provider message ID / status).
import {
  createChannelService,
  createPostgresChannelRepository,
  type SqlPool,
} from "@/modules/channels";
import { WHATSAPP_PROVIDER, type WhatsAppConfig } from "./config";
import { verifyHandshake, verifySignature } from "./signature";
import { parseWebhook } from "./webhook";

export const MAX_WEBHOOK_BYTES = 1024 * 1024;

export interface WebhookResponse {
  status: number;
  body: {
    status: "accepted" | "refused" | "pending";
    code: string;
    message: string;
    received?: number;
    duplicates?: number;
    ignored?: number;
  };
}

const REFUSAL_TEXT: Record<string, string> = {
  whatsapp_unconfigured:
    "WhatsApp no está configurado en esta instalación; no se recibió nada (pendiente de configuración).",
  whatsapp_demo_mode: "Modo demostración: WhatsApp está desactivado y no se recibe nada.",
  whatsapp_invalid_config:
    "La configuración de WhatsApp no es válida; no se recibió nada hasta corregirla.",
  payload_too_large: "El contenido excede el tamaño permitido.",
  signature_invalid: "Firma ausente o no válida; la solicitud se rechazó.",
  payload_invalid: "El contenido no es JSON válido.",
  channel_store_unconfigured:
    "La cola de canales no está disponible en este entorno; el proveedor debe reintentar.",
  verification_failed: "La verificación del webhook falló.",
};

function respond(status: number, kind: WebhookResponse["body"]["status"], code: string) {
  return {
    status,
    body: { status: kind, code, message: REFUSAL_TEXT[code] ?? "Solicitud rechazada." },
  } satisfies WebhookResponse;
}

function unavailable(config: WhatsAppConfig): WebhookResponse | null {
  if (config.state === "configured") return null;
  if (config.reason === "demo_mode") return respond(503, "pending", "whatsapp_demo_mode");
  if (config.reason === "invalid") return respond(503, "pending", "whatsapp_invalid_config");
  return respond(503, "pending", "whatsapp_unconfigured");
}

/** GET verification handshake: echoes the challenge as plain text when the token matches. */
export function receiveVerification(
  config: WhatsAppConfig,
  params: URLSearchParams,
): { status: number; text: string } | WebhookResponse {
  const pending = unavailable(config);
  if (pending || config.state !== "configured") return pending!;
  const check = verifyHandshake(params, config.verifyToken);
  if (!check.ok) return respond(403, "refused", "verification_failed");
  return { status: 200, text: check.challenge };
}

export async function receiveWebhook(input: {
  config: WhatsAppConfig;
  pool: SqlPool | null;
  rawBody: string;
  signature: string | null;
  now: Date;
}): Promise<WebhookResponse> {
  const { config } = input;
  const pending = unavailable(config);
  if (pending || config.state !== "configured") return pending!;
  if (Buffer.byteLength(input.rawBody) > MAX_WEBHOOK_BYTES) {
    return respond(413, "refused", "payload_too_large");
  }
  if (!verifySignature(input.rawBody, input.signature, config.appSecret)) {
    return respond(401, "refused", "signature_invalid");
  }
  let parsed: ReturnType<typeof parseWebhook>;
  try {
    parsed = parseWebhook(input.rawBody);
  } catch {
    return respond(400, "refused", "payload_invalid");
  }
  if (!input.pool) return respond(503, "pending", "channel_store_unconfigured");

  // Trusted mapping: an enabled WhatsApp account decides the property, never the payload.
  const accounts = [...new Set(parsed.items.map((i) => i.accountRef))];
  const properties = new Map<string, string>();
  if (accounts.length) {
    try {
      const { rows } = await input.pool.query(
        `select account_ref, property_id from public.channel_accounts
          where provider = $1 and channel = 'whatsapp' and enabled and account_ref = any($2::text[])`,
        [WHATSAPP_PROVIDER, accounts],
      );
      for (const row of rows as { account_ref: string; property_id: string }[]) {
        properties.set(row.account_ref, row.property_id);
      }
    } catch {
      return respond(503, "pending", "channel_store_unconfigured");
    }
  }

  const service = createChannelService({ repository: createPostgresChannelRepository(input.pool) });
  let received = 0;
  let duplicates = 0;
  let ignored = parsed.skipped;
  for (const item of parsed.items) {
    const propertyId = properties.get(item.accountRef);
    if (!propertyId) {
      // An account this installation does not serve: never stored, never guessed.
      ignored++;
      continue;
    }
    const result = await service.ingestInbound({
      provider: WHATSAPP_PROVIDER,
      accountRef: item.accountRef,
      propertyId,
      kind: item.kind,
      providerEventId: item.providerEventId,
      payloadVersion: 1,
      payloadHash: item.payloadHash,
      payloadRef: null,
      normalized: item.normalized,
      correlationId: `whatsapp-in-${crypto.randomUUID()}`,
      receivedAt: input.now,
    });
    if (result.status === "ok") {
      if (result.data.replayed) duplicates++;
      else received++;
    } else if (result.status === "conflict" || result.status === "validation") {
      // Same provider event ID with different content, or unusable: recorded by the queue as
      // a dedupe conflict; never stored twice.
      ignored++;
    } else {
      return respond(503, "pending", "channel_store_unconfigured");
    }
  }
  return {
    status: 200,
    body: {
      status: "accepted",
      code: received ? "queued" : duplicates ? "duplicate_ignored" : "nothing_to_store",
      message: duplicates
        ? "Evento recibido; los duplicados no se registraron dos veces."
        : "Evento recibido; se registrará en la conversación.",
      received,
      duplicates,
      ignored,
    },
  };
}
