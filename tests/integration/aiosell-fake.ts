import { createServer } from "node:http";
import type { FetchLike } from "@/modules/channels/ota/http";
import { AIOSELL_BASE_URL, aiosellBasic } from "@/modules/channels/aiosell/config";
import { AIOSELL_TEST_ENV } from "../fixtures/aiosell";

interface Call {
  path: string;
  body: Record<string, unknown>;
}

export async function startAiosellFake() {
  const calls: Call[] = [];
  const failures: { status: number; response: object }[] = [];
  let reservations: unknown[] = [];
  const server = createServer(async (req, res) => {
    const respond = (json: unknown, status = 200) =>
      res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(json));
    if (req.headers.authorization !== aiosellBasic(AIOSELL_TEST_ENV.POSADA_AIOSELL_BASIC_AUTH)) {
      return respond({ success: false }, 401);
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString()) as Record<string, unknown>;
    const path = req.url ?? "/";
    if (req.method !== "POST" || body.hotelCode !== "sandbox-pms")
      return respond({ success: false }, 400);
    calls.push({ path, body });
    if (path === "/data/sample-pms" && body.type === "reservation") return respond(reservations);
    if (!["/update/sample-pms", "/update-rates/sample-pms"].includes(path))
      return respond({ success: false }, 404);
    const failure = failures.shift();
    return failure ? respond(failure.response, failure.status) : respond({ success: true });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Aiosell fake did not start");
  const local = `http://127.0.0.1:${address.port}`;
  const fetchFake: FetchLike = (url, init) => {
    if (!url.startsWith(AIOSELL_BASE_URL + "/"))
      throw new Error("Aiosell test attempted unexpected egress");
    return fetch(local + url.slice(AIOSELL_BASE_URL.length), { ...init, redirect: "error" });
  };
  return {
    calls,
    failures,
    fetch: fetchFake,
    setReservations(items: unknown[]) {
      reservations = items;
    },
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      ),
  };
}
