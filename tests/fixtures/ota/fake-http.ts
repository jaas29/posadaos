// Shared loopback HTTP server for the OTA fake providers (TEST FIXTURE ONLY). It imitates the
// ASSUMED wire shapes of src/modules/channels/providers/*; it is not, and is never presented
// as, Booking.com or Expedia behaviour.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

export type Failure = number | "timeout" | "drop";

export interface RecordedRequest {
  method: string;
  path: string;
  query: URLSearchParams;
  body: string;
  authorized: boolean;
}

export type Route = (req: RecordedRequest) => {
  status: number;
  body: string;
  type?: string;
  headers?: Record<string, string>;
};

export interface FakeHttp {
  url: string;
  requests: RecordedRequest[];
  /** Fail the next `times` requests whose path starts with `prefix`. */
  failNext(prefix: string, failure: Failure, times?: number): void;
  close(): Promise<void>;
}

export async function startFakeHttp(token: string, route: Route): Promise<FakeHttp> {
  const requests: RecordedRequest[] = [];
  const failures: { prefix: string; failure: Failure; times: number }[] = [];
  const hanging = new Set<ServerResponse>();

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const recorded: RecordedRequest = {
        method: req.method ?? "GET",
        path: url.pathname,
        query: url.searchParams,
        body: Buffer.concat(chunks).toString("utf8"),
        authorized: req.headers.authorization === `Bearer ${token}`,
      };
      const fail = failures.find((f) => recorded.path.startsWith(f.prefix) && f.times > 0);
      if (fail) {
        fail.times -= 1;
        requests.push(recorded);
        if (fail.failure === "timeout") {
          hanging.add(res);
          return;
        }
        if (fail.failure === "drop") {
          req.socket.destroy();
          return;
        }
        res.writeHead(fail.failure, fail.failure === 429 ? { "Retry-After": "0" } : {});
        res.end("fallo simulado");
        return;
      }
      if (!recorded.authorized) {
        res.writeHead(401);
        res.end("no autorizado");
        return;
      }
      requests.push(recorded);
      const out = route(recorded);
      res.writeHead(out.status, { "Content-Type": out.type ?? "application/json", ...out.headers });
      res.end(out.body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    failNext(prefix, failure, times = 1) {
      failures.push({ prefix, failure, times });
    },
    async close() {
      for (const res of hanging) res.destroy();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

/** Extracts attributes of every `<Tag .../>` or `<Tag ...>` occurrence (fixture XML only). */
export function xmlElements(xml: string, tag: string): Record<string, string>[] {
  const out: Record<string, string>[] = [];
  const re = new RegExp(`<${tag}((?:\\s+[A-Za-z:]+="[^"]*")*)\\s*/?>`, "g");
  for (const m of xml.matchAll(re)) {
    const attrs: Record<string, string> = {};
    for (const a of (m[1] ?? "").matchAll(/([A-Za-z:]+)="([^"]*)"/g)) attrs[a[1]!] = a[2]!;
    out.push(attrs);
  }
  return out;
}
