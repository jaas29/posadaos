// Provider-neutral inbound e-mail webhook (P11). Public, unauthenticated by session (the
// proxy skips /api/canales/): every request must carry a valid HMAC signature inside the
// replay window. See src/modules/email/inbound.ts for the contract.
import { NextResponse, type NextRequest } from "next/server";
import {
  MAX_INBOUND_BYTES,
  SIGNATURE_HEADER,
  TIMESTAMP_HEADER,
  readEmailConfig,
  receiveInboundEmail,
} from "@/modules/email";
import { callbackChannelPool } from "@/platform/runtime-db.server";

export const dynamic = "force-dynamic";

export async function POST(request: NextRequest) {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > MAX_INBOUND_BYTES) {
    return NextResponse.json(
      {
        status: "refused",
        code: "payload_too_large",
        message: "El contenido excede el tamaño permitido.",
      },
      { status: 413 },
    );
  }
  const config = readEmailConfig();
  const rawBody = await request.text();
  const result = await receiveInboundEmail({
    config,
    pool: config.state === "configured" ? await callbackChannelPool() : null,
    rawBody,
    timestamp: request.headers.get(TIMESTAMP_HEADER),
    signature: request.headers.get(SIGNATURE_HEADER),
    now: new Date(),
  });
  return NextResponse.json(result.body, {
    status: result.status,
    headers: { "Cache-Control": "no-store" },
  });
}
