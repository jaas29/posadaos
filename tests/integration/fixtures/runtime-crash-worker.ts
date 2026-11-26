import pg from "pg";
import { createChannelWorker } from "@/workers/channel-worker";
import { createPostgresChannelRepository } from "@/modules/channels";
import { workerWiring } from "@/workers/wiring";
import { readEmailConfig } from "@/modules/email";
const url = process.env.RUNTIME_TEST_DB_URL;
if (!url || !["127.0.0.1", "localhost"].includes(new URL(url).hostname))
  throw new Error("Solo base local desechable.");
const sql = new pg.Pool({ connectionString: url, max: 2 });
const wiring = workerWiring({ email: readEmailConfig({}), sql });
const handlers = Object.fromEntries(
  Object.entries(wiring.inboundHandlers).map(([kind, handler]) => [
    kind,
    async (...args: Parameters<typeof handler>) => {
      if (args[0].accountRef !== process.env.RUNTIME_CRASH_ACCOUNT)
        return { kind: "retryable" as const, code: "other_test" };
      const result = await handler(...args);
      if (result.kind !== "succeeded") throw new Error(JSON.stringify(result));
      process.stdout.write("business-committed\n");
      return new Promise<never>(() => {});
    },
  ]),
);
const worker = createChannelWorker({
  workerId: `crash-${process.pid}`,
  repository: createPostgresChannelRepository(sql),
  providers: wiring.providers,
  inboundHandlers: handlers,
});
await worker.runOnce();
