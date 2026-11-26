// Normalizes a verified WhatsApp Cloud API webhook body into provider-neutral inbound items
// (P12). Everything here is untrusted guest/provider content: it is bounded, typed and kept as
// data only. Unknown shapes are skipped and counted, never guessed.
//
// VERIFIED (Meta "webhooks components" page, read 2026-11-03): object
// "whatsapp_business_account"; entry[].changes[] with field "messages" and a value holding
// messaging_product, metadata.{display_phone_number, phone_number_id}; incoming messages in
// value.messages[] with from, id, timestamp, type and a type-specific object (text.body);
// value.contacts[] with profile.name and wa_id; status updates in value.statuses[] with id,
// status, timestamp, recipient_id; outgoing-message errors in value.statuses[].errors.
// ASSUMED: the complete status set (sent/delivered/read/failed), media object fields (id,
// mime_type, filename, caption), errors[].{code,title}, and timestamps as Unix seconds.
import { hashNormalized } from "@/modules/channels";

export const KIND_MESSAGE_RECEIVED = "whatsapp.received";
export const KIND_MESSAGE_STATUS = "whatsapp.status";
export const STATUS_VALUES = ["sent", "delivered", "read", "failed"] as const;

export interface NormalizedInbound {
  accountRef: string;
  kind: typeof KIND_MESSAGE_RECEIVED | typeof KIND_MESSAGE_STATUS;
  providerEventId: string;
  payloadHash: string;
  normalized: Record<string, unknown>;
  occurredAt: string | null;
}

export interface ParsedWebhook {
  items: NormalizedInbound[];
  skipped: number;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => Boolean(v) && typeof v === "object" && !Array.isArray(v);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v.slice(0, 200) : []);
function str(v: unknown, max: number): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t && t.length <= max ? t : null;
}
function text(v: unknown, max: number): string | null {
  return typeof v === "string" && v.trim() ? v.slice(0, max) : null;
}

/** Unix seconds (string or number) to ISO; anything else is null. */
function instant(v: unknown): string | null {
  const n = typeof v === "string" && /^[0-9]{1,12}$/.test(v) ? Number(v) : v;
  if (typeof n !== "number" || !Number.isInteger(n) || n <= 0) return null;
  const d = new Date(n * 1000);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

const MEDIA_LABELS: Record<string, string> = {
  image: "Imagen",
  audio: "Audio",
  video: "Video",
  document: "Documento",
  sticker: "Sticker",
};

function messageContent(m: Obj): {
  body: string;
  attachments: { name: string; content_type?: string; provider_ref?: string }[];
} {
  const type = typeof m.type === "string" ? m.type : "unknown";
  if (type === "text" && isObj(m.text)) {
    const body = text(m.text.body, 20000);
    if (body) return { body, attachments: [] };
  }
  const label = MEDIA_LABELS[type];
  if (label && isObj(m[type])) {
    const media = m[type] as Obj;
    const caption = text(media.caption, 4000);
    const attachment = {
      name: str(media.filename, 200) ?? label.toLowerCase(),
      ...(str(media.mime_type, 100) ? { content_type: str(media.mime_type, 100)! } : {}),
      ...(str(media.id, 300) ? { provider_ref: str(media.id, 300)! } : {}),
    };
    return {
      body: `[${label} recibido por WhatsApp; el archivo no se descarga en esta versión]${caption ? `\n${caption}` : ""}`,
      attachments: [attachment],
    };
  }
  if (type === "location") {
    return {
      body: "[Ubicación compartida por WhatsApp; no se muestra en esta versión]",
      attachments: [],
    };
  }
  if (type === "button" && isObj(m.button) && text(m.button.text, 1000)) {
    return { body: text(m.button.text, 1000)!, attachments: [] };
  }
  const safeType = /^[a-z_]{1,40}$/.test(type) ? type : "desconocido";
  return {
    body: `[Mensaje de WhatsApp de tipo «${safeType}» no compatible con esta versión]`,
    attachments: [],
  };
}

function errorsOf(v: unknown): { code: string; title: string | null }[] {
  return arr(v)
    .slice(0, 5)
    .flatMap((e) => {
      if (!isObj(e)) return [];
      const code =
        typeof e.code === "number" || typeof e.code === "string"
          ? String(e.code).slice(0, 40)
          : null;
      return code ? [{ code, title: str(e.title, 300) }] : [];
    });
}

/** Parses the JSON text of a verified webhook. Throws only for non-JSON input. */
export function parseWebhook(raw: string): ParsedWebhook {
  const body: unknown = JSON.parse(raw);
  const items: NormalizedInbound[] = [];
  let skipped = 0;
  if (!isObj(body) || body.object !== "whatsapp_business_account") return { items, skipped: 1 };
  for (const entry of arr(body.entry)) {
    if (!isObj(entry)) {
      skipped++;
      continue;
    }
    for (const change of arr(entry.changes)) {
      if (!isObj(change) || change.field !== "messages" || !isObj(change.value)) {
        skipped++;
        continue;
      }
      const value = change.value;
      const metadata = isObj(value.metadata) ? value.metadata : {};
      const accountRef = str(metadata.phone_number_id, 32);
      if (!accountRef || !/^[0-9]{5,32}$/.test(accountRef)) {
        skipped++;
        continue;
      }
      const names = new Map<string, string>();
      for (const c of arr(value.contacts)) {
        if (!isObj(c)) continue;
        const waId = str(c.wa_id, 32);
        const name = isObj(c.profile) ? str(c.profile.name, 200) : null;
        if (waId && name) names.set(waId, name);
      }
      for (const m of arr(value.messages)) {
        const id = isObj(m) ? str(m.id, 300) : null;
        const from = isObj(m) ? str(m.from, 32) : null;
        if (!isObj(m) || !id || !from || !/^[0-9]{5,32}$/.test(from)) {
          skipped++;
          continue;
        }
        const content = messageContent(m);
        const normalized = {
          wamid: id,
          wa_id: from,
          profile_name: names.get(from) ?? null,
          type: typeof m.type === "string" ? m.type.slice(0, 40) : "unknown",
          body: content.body,
          attachments: content.attachments,
          occurred_at: instant(m.timestamp),
        };
        items.push({
          accountRef,
          kind: KIND_MESSAGE_RECEIVED,
          providerEventId: id,
          payloadHash: hashNormalized(normalized),
          normalized,
          occurredAt: normalized.occurred_at,
        });
      }
      for (const s of arr(value.statuses)) {
        const id = isObj(s) ? str(s.id, 300) : null;
        const status = isObj(s) ? str(s.status, 40) : null;
        if (!isObj(s) || !id || !status || !/^[a-z_]{1,40}$/.test(status)) {
          skipped++;
          continue;
        }
        const normalized = {
          wamid: id,
          status,
          recipient_id: str(s.recipient_id, 32),
          occurred_at: instant(s.timestamp),
          errors: errorsOf(s.errors),
        };
        items.push({
          accountRef,
          kind: KIND_MESSAGE_STATUS,
          // One message produces one event per status (sent, delivered, read...).
          providerEventId: `${id}:${status}`,
          payloadHash: hashNormalized(normalized),
          normalized,
          occurredAt: normalized.occurred_at,
        });
      }
    }
  }
  return { items, skipped };
}
