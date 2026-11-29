import { createHmac } from "node:crypto";

// Fictional secret shared only by the local Playwright server and tests.
export const WORKER_TICK_TEST_SECRET = "ac".repeat(32);

export function signedTickHeaders(secret: string, timestamp = Math.floor(Date.now() / 1000)) {
  return {
    "x-posada-timestamp": String(timestamp),
    "x-posada-signature": createHmac("sha256", secret)
      .update(`worker-tick:v1:${timestamp}`)
      .digest("hex"),
  };
}

export function deferred<T>() {
  let finish!: (value: T) => void;
  const promise = new Promise<T>((resolve) => {
    finish = resolve;
  });
  return { promise, resolve: finish };
}
