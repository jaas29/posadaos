// What a provider module supplies to the worker: an outbound P13 adapter plus a pull source for
// reservations and messages, with an acknowledgement sent only after the pulled items are
// durably stored in the P13 inbox.
import type { HandlerOutcome, OutboundAdapter } from "../types";
import type { FetchLike } from "./http";
import type { OtaProvider, OtaPullResult } from "./types";

export interface OtaConnector {
  readonly provider: OtaProvider;
  readonly adapter: OutboundAdapter;
  pull(accountRef: string): Promise<OtaPullResult>;
  acknowledge(
    accountRef: string,
    receipt: Extract<OtaPullResult, { status: "ok" }>["receipt"],
  ): Promise<{ ok: true } | { ok: false; code: string }>;
}

export interface ConnectorOptions {
  endpoint: string;
  token: string;
  fetch?: FetchLike;
}

export function defaultFetch(): FetchLike {
  return (input, init) => fetch(input, init);
}

export const PAYLOAD_INVALID: HandlerOutcome = { kind: "terminal", code: "payload_invalid" };
