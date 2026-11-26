// Nestiz webhook (TEST MODE ONLY). Public, unauthenticated by session (the proxy skips
// /api/canales/): every POST must carry a valid Nestiz-Signature within 5 minutes. Booking
// events are only enqueued in the durable inbox; the worker applies them.
import { NextResponse, type NextRequest } from "next/server";
import {
  NESTIZ_MAX_WEBHOOK_BYTES,
  NESTIZ_SIGNATURE_HEADER,
  readNestizConfig,
  receiveNestizWebhook,
} from "@/modules/channels/nestiz";
import { callbackChannelPool } from "@/platform/runtime-db.server";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

export async function POST(request: NextRequest) {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > NESTIZ_MAX_WEBHOOK_BYTES) {
    return NextResponse.json(
      {
        status: "refused",
        code: "payload_too_large",
        message: "El contenido excede el tamaño permitido.",
      },
      { status: 413, headers: NO_STORE },
    );
  }
  const config = readNestizConfig();
  const rawBody = await request.text();
  const result = await receiveNestizWebhook({
    config,
    pool: config.state === "configured" ? await callbackChannelPool() : null,
    rawBody,
    signature: request.headers.get(NESTIZ_SIGNATURE_HEADER),
    now: new Date(),
  });
  return NextResponse.json(result.body, { status: result.status, headers: NO_STORE });
}
