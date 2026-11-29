import { describe, expect, it, vi } from "vitest";
import type { SqlPool } from "@/modules/channels";
import { handleWorkerTick, runOnlineTick } from "@/workers/online";

import {
  deferred,
  signedTickHeaders,
  WORKER_TICK_TEST_SECRET as secret,
} from "../fixtures/online-worker";

const request = (value?: string, timestamp?: number) =>
  new Request("http://localhost/api/worker/tick", {
    method: "POST",
    headers: value ? signedTickHeaders(value, timestamp) : {},
  });

describe("online worker trigger", () => {
  it.each([undefined, "wrong", "bc".repeat(32)])(
    "rejects invalid authorization (%s)",
    async (value) => {
      const run = vi.fn();
      expect((await handleWorkerTick(request(value), secret, run)).status).toBe(401);
      expect(run).not.toHaveBeenCalled();
    },
  );

  it("rejects an expired or future signature", async () => {
    const run = vi.fn();
    const now = Math.floor(Date.now() / 1000);
    expect((await handleWorkerTick(request(secret, now - 61), secret, run)).status).toBe(401);
    expect((await handleWorkerTick(request(secret, now + 60), secret, run)).status).toBe(401);
    expect(run).not.toHaveBeenCalled();
  });

  it("stays disabled without a correctly formatted server secret", async () => {
    const run = vi.fn();
    expect((await handleWorkerTick(request(secret), undefined, run)).status).toBe(503);
    expect((await handleWorkerTick(request(secret), "short", run)).status).toBe(503);
    expect(run).not.toHaveBeenCalled();
  });

  it("returns only counts on success and hides infrastructure failures", async () => {
    const result = await handleWorkerTick(request(secret), secret, async () => ({
      status: "ok",
      claimed: 3,
    }));
    expect(result.headers.get("cache-control")).toBe("no-store");
    expect(await result.json()).toEqual({ estado: "completado", trabajos: 3 });
    const error = await handleWorkerTick(request(secret), secret, async () => {
      throw new Error("private");
    });
    expect(error.status).toBe(503);
    expect(await error.text()).not.toContain("private");
  });

  it("returns at its deadline and fences a connection that arrives late", async () => {
    const query = vi.fn();
    const connection = deferred<SqlPool>();
    const result = await runOnlineTick(() => connection.promise, 1, 10);
    expect(result).toEqual({ status: "timed_out" });
    connection.resolve({ query, connect: vi.fn() });
    await connection.promise;
    expect(query).not.toHaveBeenCalled();
  });
});
