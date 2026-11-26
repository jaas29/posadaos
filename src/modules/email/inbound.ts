// Provider-neutral inbound e-mail webhook contract (P11).
//
// A provider (or a small relay in front of one) POSTs a normalized JSON event:
//   POST /api/canales/correo/entrante
//   X-Posada-Timestamp: <unix seconds>
//   X-Posada-Signature: v1=<hex HMAC-SHA256(secret, "<timestamp>.<raw body>")>
// The secret is POSADA_EMAIL_INBOUND_SECRET. Requests outside the replay window, with a bad
// signature, or with an invalid body are refused before anything is stored. The body is
// untrusted guest content: it is reduced to minimized plain text here and is never treated as
// instructions.
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { htmlToText, normalizeText, stripUnsafeCharacters } from "./html";

export const SIGNATURE_HEADER = "x-posada-signature";
export const TIMESTAMP_HEADER = "x-posada-timestamp";
/** Accepted clock skew / replay window in either direction. */
export const REPLAY_WINDOW_SECONDS = 300;
export const MAX_INBOUND_BYTES = 512 * 1024;
export const MAX_BODY_CHARS = 20_000;

export type SignatureCheck =
  | { ok: true }
  | {
      ok: false;
      code: "signature_missing" | "signature_invalid" | "timestamp_invalid" | "timestamp_expired";
    };

export function signPayload(secret: string, timestamp: string, rawBody: string): string {
  return `v1=${createHmac("sha256", secret).update(`${timestamp}.${rawBody}`).digest("hex")}`;
}

/** Constant-time HMAC verification with a bounded replay window. */
export function verifySignature(input: {
  secret: string;
  rawBody: string;
  timestamp: string | null;
  signature: string | null;
  now: Date;
}): SignatureCheck {
  if (!input.signature || !input.timestamp) return { ok: false, code: "signature_missing" };
  if (!/^\d{1,12}$/.test(input.timestamp)) return { ok: false, code: "timestamp_invalid" };
  const age = Math.abs(input.now.getTime() / 1000 - Number(input.timestamp));
  if (!(age <= REPLAY_WINDOW_SECONDS)) return { ok: false, code: "timestamp_expired" };
  const expected = Buffer.from(signPayload(input.secret, input.timestamp, input.rawBody));
  const given = Buffer.from(input.signature.trim());
  // Compare equal-length buffers only; a length mismatch still performs one comparison.
  const same =
    given.length === expected.length
      ? timingSafeEqual(given, expected)
      : (timingSafeEqual(expected, expected), false);
  return same ? { ok: true } : { ok: false, code: "signature_invalid" };
}

const EMAIL = /^[^@\s<>",;]+@[^@\s<>",;]+\.[^@\s<>",;]+$/;
const MESSAGE_ID = /^<[^<>\s]{1,296}@[^<>\s]{1,296}>$/;

/** Accepts `<id@host>` or a bare `id@host`; returns the bracketed form or null. */
export function normalizeMessageId(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const bracketed = trimmed.startsWith("<") ? trimmed : `<${trimmed}>`;
  return bracketed.length <= 300 && MESSAGE_ID.test(bracketed) ? bracketed : null;
}

/** References may arrive as a header string or a list; keeps valid IDs in order (max 50). */
export function parseReferences(value: unknown): string[] {
  const raw = Array.isArray(value)
    ? value.flatMap((v) => (typeof v === "string" ? v.split(/\s+/) : []))
    : typeof value === "string"
      ? value.split(/\s+/)
      : [];
  const out: string[] = [];
  for (const item of raw) {
    const id = normalizeMessageId(item);
    if (id && !out.includes(id)) out.push(id);
  }
  // The root (first) and the most recent ancestors matter most for threading.
  return out.length > 50 ? [out[0]!, ...out.slice(-49)] : out;
}

const attachmentSchema = z.object({
  name: z.string().max(500).optional(),
  filename: z.string().max(500).optional(),
  content_type: z.string().max(200).optional(),
  size_bytes: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
});

export const inboundEmailSchema = z.object({
  event_id: z.string().trim().min(1).max(200).optional(),
  message_id: z.string().max(400),
  in_reply_to: z.string().max(400).nullish(),
  references: z.union([z.string().max(20_000), z.array(z.string().max(400)).max(200)]).nullish(),
  from: z.object({
    address: z.string().max(320),
    name: z.string().max(500).nullish(),
  }),
  to: z.array(z.string().max(320)).max(50).nullish(),
  subject: z.string().max(2_000).nullish(),
  text: z.string().max(1_000_000).nullish(),
  html: z.string().max(2_000_000).nullish(),
  received_at: z.iso.datetime({ offset: true }).nullish(),
  attachments: z.array(attachmentSchema).max(50).nullish(),
});

/** Minimized, sanitized inbound e-mail stored in the channel job (and passed to messaging). */
export interface NormalizedInboundEmail {
  message_id: string;
  in_reply_to: string | null;
  references: string[];
  from_address: string;
  from_name: string | null;
  subject: string | null;
  text: string;
  occurred_at: string | null;
  attachments: { name: string; content_type?: string; size_bytes?: number }[];
  /** True when the body came from HTML that was reduced to text. */
  converted_from_html: boolean;
}

export type InboundParse =
  | { ok: true; eventId: string; email: NormalizedInboundEmail }
  | {
      ok: false;
      code: "payload_invalid" | "message_id_invalid" | "sender_invalid" | "body_required";
    };

function oneLine(value: string | null | undefined, max: number): string | null {
  if (!value) return null;
  const clean = stripUnsafeCharacters(value).replace(/\s+/g, " ").trim();
  return clean ? clean.slice(0, max) : null;
}

export function parseInboundEmail(raw: unknown): InboundParse {
  const parsed = inboundEmailSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, code: "payload_invalid" };
  const v = parsed.data;
  const messageId = normalizeMessageId(v.message_id);
  if (!messageId) return { ok: false, code: "message_id_invalid" };
  const from = v.from.address.trim().toLowerCase();
  if (from.length > 320 || !EMAIL.test(from)) return { ok: false, code: "sender_invalid" };

  const plain = v.text ? normalizeText(v.text) : "";
  const fromHtml = !plain && v.html ? htmlToText(v.html) : "";
  let text = plain || fromHtml;
  if (text.length > MAX_BODY_CHARS) {
    text = `${text.slice(0, MAX_BODY_CHARS - 40).trimEnd()}\n[… mensaje recortado]`;
  }
  const attachments = (v.attachments ?? []).slice(0, 20).flatMap((a) => {
    const name = oneLine(a.name ?? a.filename ?? null, 200) ?? "Adjunto sin nombre";
    const contentType = oneLine(a.content_type ?? null, 100);
    return [
      {
        name,
        ...(contentType ? { content_type: contentType } : {}),
        ...(a.size_bytes !== undefined ? { size_bytes: a.size_bytes } : {}),
      },
    ];
  });
  if (!text && attachments.length === 0) return { ok: false, code: "body_required" };

  return {
    ok: true,
    // Without a provider event id the Message-ID identifies the delivery.
    eventId: v.event_id ?? messageId,
    email: {
      message_id: messageId,
      in_reply_to: normalizeMessageId(v.in_reply_to ?? null),
      references: parseReferences(v.references ?? null),
      from_address: from,
      from_name: oneLine(v.from.name ?? null, 200),
      subject: oneLine(v.subject ?? null, 200),
      text,
      occurred_at: v.received_at ? new Date(v.received_at).toISOString() : null,
      attachments,
      converted_from_html: Boolean(fromHtml),
    },
  };
}

/** Spanish response text for refusals (never echoes request content). */
export const INBOUND_REFUSAL_TEXT: Record<string, string> = {
  email_inbound_unconfigured:
    "La recepción de correo no está configurada en esta instalación; no se procesó nada.",
  email_account_unconfigured:
    "La cuenta de correo no está asociada a ningún hotel; no se procesó nada.",
  channel_store_unconfigured:
    "La cola de canales no está disponible en este entorno; no se procesó nada.",
  signature_missing: "Falta la firma o la marca de tiempo.",
  signature_invalid: "Firma no válida.",
  timestamp_invalid: "Marca de tiempo no válida.",
  timestamp_expired: "La solicitud está fuera de la ventana permitida (posible repetición).",
  payload_too_large: "El contenido excede el tamaño permitido.",
  payload_invalid: "El contenido no tiene el formato esperado.",
  message_id_invalid: "Falta un Message-ID válido.",
  sender_invalid: "El remitente no es una dirección de correo válida.",
  body_required: "El mensaje no tiene texto ni adjuntos.",
  idempotency_key_reused: "Este evento ya se recibió con otro contenido; no se aplicó.",
};
