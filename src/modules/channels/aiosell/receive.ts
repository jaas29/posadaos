import { createChannelService, createPostgresChannelRepository, type SqlPool } from "../index";
import { type AiosellConfig, verifyAiosellAuth } from "./config";
import { enqueueAiosellBooking, normalizeAiosellBooking } from "./inbound";

export const AIOSELL_MAX_WEBHOOK_BYTES = 256 * 1024;
const noStore = { "Cache-Control": "no-store" };

function refuse(status: number, message: string) {
  return Response.json({ success: false, message }, { status, headers: noStore });
}

async function readBody(request: Request) {
  const reader = request.body?.getReader();
  if (!reader) return "";
  let size = 0;
  const utf8 = new TextDecoder();
  const chunks: string[] = [];
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > AIOSELL_MAX_WEBHOOK_BYTES) {
        void reader.cancel().catch(() => undefined);
        return null;
      }
      chunks.push(utf8.decode(part.value, { stream: true }));
    }
    return chunks.join("") + utf8.decode();
  } finally {
    reader.releaseLock();
  }
}

export async function receiveAiosellWebhook(
  request: Request,
  config: AiosellConfig,
  getPool: () => Promise<SqlPool | null>,
) {
  if (config.state !== "configured" || !config.webhookSecret) {
    return refuse(503, "El webhook de Aiosell no está configurado.");
  }
  if (!verifyAiosellAuth(request.headers.get("authorization"), config.webhookSecret)) {
    return refuse(401, "Autenticación no válida.");
  }
  if (Number(request.headers.get("content-length")) > AIOSELL_MAX_WEBHOOK_BYTES) {
    return refuse(413, "El contenido excede el tamaño permitido.");
  }
  let event;
  try {
    const body = await readBody(request);
    if (body === null) return refuse(413, "El contenido excede el tamaño permitido.");
    event = normalizeAiosellBooking(JSON.parse(body));
  } catch {
    return refuse(400, "El contenido no es un evento de reserva válido.");
  }
  if (!event) return refuse(400, "El contenido no es un evento de reserva válido.");
  try {
    const pool = await getPool();
    if (pool) {
      const { rows } = await pool.query("select public.aiosell_fixture_property() as property_id");
      const { property_id: propertyId } = rows[0] as { property_id: string | null };
      const channels = createChannelService({ repository: createPostgresChannelRepository(pool) });
      if (propertyId && (await enqueueAiosellBooking(channels, propertyId, event, new Date()))) {
        const message = {
          new: "Reservation Updated Successfully",
          modified: "Reservation Modified Successfully",
          cancelled: "Reservation Cancelled Successfully",
        }[event.status];
        return Response.json({ success: true, message }, { headers: noStore });
      }
    }
  } catch {
    // Deliberately avoid returning or logging SQL errors and provider content.
  }
  return refuse(503, "La cola de Aiosell no está disponible. Reintente el envío.");
}
