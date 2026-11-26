// Inbound e-mail webhook processing (P11), independent of the HTTP framework so it can be
// tested directly. Order: configuration → size → signature/replay window → payload → trusted
// account→property mapping → durable P13 inbox job. Nothing is stored before the signature
// is verified, and the stored job holds only the minimized, sanitized e-mail.
import {
  createChannelService,
  createPostgresChannelRepository,
  hashNormalized,
  type SqlPool,
} from "@/modules/channels";
import { EMAIL_PROVIDER, EMAIL_RECEIVED_KIND, type EmailChannelConfig } from "./config";
import {
  INBOUND_REFUSAL_TEXT,
  MAX_INBOUND_BYTES,
  parseInboundEmail,
  verifySignature,
} from "./inbound";

export interface InboundResponse {
  status: number;
  body: { status: "accepted" | "refused"; code: string; message: string; replayed?: boolean };
}

function refuse(status: number, code: string): InboundResponse {
  return {
    status,
    body: {
      status: "refused",
      code,
      message: INBOUND_REFUSAL_TEXT[code] ?? "Solicitud rechazada.",
    },
  };
}

export async function receiveInboundEmail(input: {
  config: EmailChannelConfig;
  pool: SqlPool | null;
  rawBody: string;
  timestamp: string | null;
  signature: string | null;
  now: Date;
}): Promise<InboundResponse> {
  const { config } = input;
  if (config.state !== "configured" || !config.inboundSecret) {
    return refuse(503, "email_inbound_unconfigured");
  }
  if (Buffer.byteLength(input.rawBody) > MAX_INBOUND_BYTES) return refuse(413, "payload_too_large");
  const check = verifySignature({
    secret: config.inboundSecret,
    rawBody: input.rawBody,
    timestamp: input.timestamp,
    signature: input.signature,
    now: input.now,
  });
  if (!check.ok) return refuse(401, check.code);

  let json: unknown;
  try {
    json = JSON.parse(input.rawBody);
  } catch {
    return refuse(400, "payload_invalid");
  }
  const parsed = parseInboundEmail(json);
  if (!parsed.ok) return refuse(422, parsed.code);
  if (!input.pool) return refuse(503, "channel_store_unconfigured");

  // Trusted mapping: the configured account decides the property, never the payload.
  let propertyId: string | undefined;
  try {
    const { rows } = await input.pool.query(
      `select property_id from public.channel_accounts
        where provider = $1 and channel = 'email' and account_ref = $2 and enabled`,
      [EMAIL_PROVIDER, config.accountRef],
    );
    propertyId = (rows[0] as { property_id?: string } | undefined)?.property_id;
  } catch {
    return refuse(503, "channel_store_unconfigured");
  }
  if (!propertyId) return refuse(503, "email_account_unconfigured");

  const service = createChannelService({ repository: createPostgresChannelRepository(input.pool) });
  const normalized = parsed.email as unknown as Record<string, unknown>;
  const result = await service.ingestInbound({
    provider: EMAIL_PROVIDER,
    accountRef: config.accountRef,
    propertyId,
    kind: EMAIL_RECEIVED_KIND,
    providerEventId: parsed.eventId,
    payloadVersion: 1,
    payloadHash: hashNormalized(normalized),
    payloadRef: null,
    normalized,
    correlationId: `email-in-${crypto.randomUUID()}`,
    receivedAt: input.now,
  });
  if (result.status === "ok") {
    return {
      status: 202,
      body: {
        status: "accepted",
        code: result.data.replayed ? "duplicate_ignored" : "queued",
        message: result.data.replayed
          ? "Este correo ya se había recibido; no se registró dos veces."
          : "Correo recibido; se registrará en la conversación.",
        replayed: result.data.replayed,
      },
    };
  }
  if (result.status === "conflict") return refuse(409, "idempotency_key_reused");
  if (result.status === "validation") return refuse(422, "payload_invalid");
  return refuse(503, "channel_store_unconfigured");
}
