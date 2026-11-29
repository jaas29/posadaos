import { callbackChannelPool } from "@/platform/runtime-db.server";
import { handleWorkerTick, runOnlineTick } from "@/workers/online";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

export function POST(request: Request) {
  return handleWorkerTick(request, process.env.POSADA_WORKER_TICK_SECRET, (signedAt) =>
    runOnlineTick(callbackChannelPool, signedAt),
  );
}
