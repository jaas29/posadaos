// Payment processor webhook (P08). Public, without a staff session (the proxy skips
// /api/canales/): every request is authenticated by the configured adapter (simulated test
// provider: HMAC signature, constant-time compare, replay window) before anything is stored.
// The raw body is never stored or logged.
import { NextResponse, type NextRequest } from "next/server";
import {
  MAX_WEBHOOK_BYTES,
  readPaymentConfig,
  receivePaymentWebhook,
  resolvePaymentProvider,
} from "@/modules/payments";
import { callbackChannelPool } from "@/platform/runtime-db.server";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_WEBHOOK_BYTES) {
    return NextResponse.json(
      {
        status: "refused",
        code: "payload_too_large",
        message: "El contenido excede el tamaño permitido.",
      },
      { status: 413 },
    );
  }
  const config = readPaymentConfig();
  const sql = config.state === "configured" ? await callbackChannelPool() : null;
  const result = await receivePaymentWebhook({
    adapter: resolvePaymentProvider(config, sql),
    sql,
    rawBody: await request.text(),
    headers: request.headers,
    now: new Date(),
  });
  return NextResponse.json(result.body, {
    status: result.status,
    headers: { "Cache-Control": "no-store" },
  });
}
