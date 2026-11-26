// WhatsApp Cloud API webhook (P12). Public, unauthenticated by session (the proxy skips
// /api/canales/): GET is the verification handshake (verify token), POST must carry a valid
// X-Hub-Signature-256 HMAC over the raw body. See src/modules/whatsapp/receive.ts.
import { NextResponse, type NextRequest } from "next/server";
import {
  MAX_WEBHOOK_BYTES,
  readWhatsAppConfig,
  receiveVerification,
  receiveWebhook,
  SIGNATURE_HEADER,
} from "@/modules/whatsapp";
import { callbackChannelPool } from "@/platform/runtime-db.server";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

export function GET(request: NextRequest) {
  const result = receiveVerification(readWhatsAppConfig(), request.nextUrl.searchParams);
  if ("text" in result) {
    return new NextResponse(result.text, {
      status: result.status,
      headers: { ...NO_STORE, "Content-Type": "text/plain; charset=utf-8" },
    });
  }
  return NextResponse.json(result.body, { status: result.status, headers: NO_STORE });
}

export async function POST(request: NextRequest) {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_WEBHOOK_BYTES) {
    return NextResponse.json(
      {
        status: "refused",
        code: "payload_too_large",
        message: "El contenido excede el tamaño permitido.",
      },
      { status: 413, headers: NO_STORE },
    );
  }
  const config = readWhatsAppConfig();
  // The signature covers the exact bytes received; read them once, before any parsing.
  const rawBody = await request.text();
  const result = await receiveWebhook({
    config,
    pool: config.state === "configured" ? await callbackChannelPool() : null,
    rawBody,
    signature: request.headers.get(SIGNATURE_HEADER),
    now: new Date(),
  });
  return NextResponse.json(result.body, { status: result.status, headers: NO_STORE });
}
