// Child process for the P13 restart test: runs ONE worker iteration against this slot's local
// database with a fictional adapter that reports each dispatch on stdout and then never
// returns, so the parent can SIGKILL the process after dispatch started. Fictional data only;
// no provider is contacted.
import pg from "pg";
import { createPostgresChannelRepository, createStaticProviderRegistry } from "@/modules/channels";
import { createChannelWorker } from "@/workers/channel-worker";

const url = process.env.POSADA_LOCAL_DB_URL;
if (!url || !["127.0.0.1", "localhost", "::1"].includes(new URL(url).hostname)) {
  throw new Error("Solo se ejecuta contra la base local desechable del slot.");
}
const leaseMs = Number(process.env.CRASH_LEASE_MS ?? "3000");
const pool = new pg.Pool({ connectionString: url, max: 2 });
const adapter = {
  provider: "sim-ota",
  capabilities: {
    outboundKinds: new Set(["message.send"]),
    idempotentDelivery: process.env.CRASH_IDEMPOTENT === "1",
  },
  deliver: (job: { id: string }) => {
    process.stdout.write(`dispatched ${job.id}\n`);
    return new Promise<never>(() => {});
  },
};
const worker = createChannelWorker({
  workerId: `crash-${process.pid}`,
  repository: createPostgresChannelRepository(pool),
  providers: createStaticProviderRegistry([{ accountRef: "cuenta-demo", adapter }]),
  inboundHandlers: {},
  leaseMs,
});
process.stdout.write("ready\n");
void worker.runOnce();
