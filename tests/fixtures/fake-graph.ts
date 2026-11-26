// Local fake of the WhatsApp Cloud API (Graph API) for P12 tests. It listens on 127.0.0.1 only,
// records every request and answers with the ASSUMED response shapes documented in
// src/modules/whatsapp/adapter.ts. No test ever contacts Meta.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { signBody } from "../../src/modules/whatsapp/signature";

export interface GraphRequest {
  method: string;
  path: string;
  authorization: string | null;
  body: Record<string, unknown>;
}

export interface FakeGraph {
  url: string;
  requests: GraphRequest[];
  /** Queue a non-default response for the next request(s). */
  respondNext(status: number, body: unknown): void;
  close(): Promise<void>;
}

export async function startFakeGraph(): Promise<FakeGraph> {
  const requests: GraphRequest[] = [];
  const queued: { status: number; body: unknown }[] = [];
  let counter = 0;
  const server: Server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => (raw += chunk));
    req.on("end", () => {
      let body: Record<string, unknown> = {};
      try {
        body = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        body = {};
      }
      requests.push({
        method: req.method ?? "",
        path: req.url ?? "",
        authorization: req.headers.authorization ?? null,
        body,
      });
      const next = queued.shift();
      const status = next?.status ?? 200;
      const payload = next?.body ?? {
        messaging_product: "whatsapp",
        contacts: [{ input: body.to, wa_id: body.to }],
        messages: [{ id: `wamid.FAKE${++counter}.${Date.now()}` }],
      };
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(payload));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    respondNext: (status, body) => queued.push({ status, body }),
    close: () => new Promise((resolve) => server.close(() => resolve())),
  };
}

const ts = (d: Date) => String(Math.floor(d.getTime() / 1000));

/** Fictional inbound text webhook body (shape per the verified Meta webhook components page). */
export function inboundTextWebhook(input: {
  phoneNumberId: string;
  waId: string;
  wamid: string;
  text: string;
  name?: string;
  at?: Date;
}) {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "0",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: {
                display_phone_number: "50600000000",
                phone_number_id: input.phoneNumberId,
              },
              contacts: [
                { profile: { name: input.name ?? "Huésped Ficticio" }, wa_id: input.waId },
              ],
              messages: [
                {
                  from: input.waId,
                  id: input.wamid,
                  timestamp: ts(input.at ?? new Date()),
                  type: "text",
                  text: { body: input.text },
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

export function inboundImageWebhook(input: {
  phoneNumberId: string;
  waId: string;
  wamid: string;
  caption?: string;
}) {
  const body = inboundTextWebhook({ ...input, text: "x" });
  const message = body.entry[0]!.changes[0]!.value.messages[0]! as Record<string, unknown>;
  delete message.text;
  message.type = "image";
  message.image = { id: "media-ficticio-1", mime_type: "image/jpeg", caption: input.caption };
  return body;
}

export function statusWebhook(input: {
  phoneNumberId: string;
  wamid: string;
  status: string;
  recipient: string;
  errors?: { code: number; title: string }[];
}) {
  return {
    object: "whatsapp_business_account",
    entry: [
      {
        id: "0",
        changes: [
          {
            field: "messages",
            value: {
              messaging_product: "whatsapp",
              metadata: {
                display_phone_number: "50600000000",
                phone_number_id: input.phoneNumberId,
              },
              statuses: [
                {
                  id: input.wamid,
                  status: input.status,
                  timestamp: ts(new Date()),
                  recipient_id: input.recipient,
                  ...(input.errors ? { errors: input.errors } : {}),
                },
              ],
            },
          },
        ],
      },
    ],
  };
}

/** Raw body and its X-Hub-Signature-256 header value. */
export function signed(payload: unknown, appSecret: string) {
  const raw = JSON.stringify(payload);
  return { raw, signature: signBody(raw, appSecret) };
}
