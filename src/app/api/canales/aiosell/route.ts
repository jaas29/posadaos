import { readAiosellConfig } from "@/modules/channels/aiosell/config";
import { receiveAiosellWebhook } from "@/modules/channels/aiosell/receive";
import { callbackChannelPool } from "@/platform/runtime-db.server";

export const dynamic = "force-dynamic";

export function POST(request: Request) {
  return receiveAiosellWebhook(request, readAiosellConfig(), callbackChannelPool);
}
