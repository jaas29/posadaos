// OTA channel module (P14 Booking.com, P15 Expedia): provider-neutral types, runtime
// configuration, provider connectors, worker intake/sync and the staff status service.
import { createBookingConnector } from "../providers/booking";
import { createExpediaConnector } from "../providers/expedia";
import type { ConnectorOptions, OtaConnector } from "./connector";
import type { OtaRuntime } from "./runtime";

export * from "./types";
export * from "./runtime";
export * from "./connector";
export * from "./format";
export * from "./http";
export * from "./intake";

/** Builds a connector only for a configured runtime (local fake server); otherwise null. */
export function createOtaConnector(
  runtime: OtaRuntime,
  overrides: Pick<ConnectorOptions, "fetch"> = {},
): OtaConnector | null {
  if (runtime.state !== "configured") return null;
  const options = { endpoint: runtime.endpoint, token: runtime.token, ...overrides };
  return runtime.provider === "booking"
    ? createBookingConnector(options)
    : createExpediaConnector(options);
}
export * from "./send";
export * from "./status";
