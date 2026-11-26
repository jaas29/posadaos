// Cloudbeds read client (getReservations, v1.3). Careful by design: Cloudbeds can block the
// hotel's own account for excess calls, and repeat blocks end API access permanently. So it
// sends one request at a time, waits between them, never retries and stops at the first error.
// Wire shapes come from the published reference; they are NOT yet verified on a real account.
import { z } from "zod";
import { isDemoMode } from "@/platform/demo-mode";

export const CLOUDBEDS_LIVE_BASE_URL = "https://api.cloudbeds.com/api/v1.3";
/** Published limit is 10 requests per second; this stays far below it. */
export const MIN_REQUEST_INTERVAL_MS = 1000;
export const PAGE_SIZE = 100;
export const MAX_PAGES = 50;

export type CloudbedsErrorCode =
  | "environment_blocked"
  | "rate_limited"
  | "rejected_key"
  | "provider_error"
  | "bad_response"
  | "network"
  | "too_many_pages";

export class CloudbedsError extends Error {
  constructor(
    readonly code: CloudbedsErrorCode,
    readonly requests: number,
  ) {
    super(code);
  }
}

const count = z.union([z.string(), z.number()]).transform((v) => Number(v) || 0);
const roomSchema = z.object({
  subReservationID: z.string().nullish(),
  roomTypeName: z.string().nullish(),
  roomName: z.string().nullish(),
  adults: count.nullish(),
  children: count.nullish(),
  roomCheckIn: z.string().nullish(),
  roomCheckOut: z.string().nullish(),
  roomStatus: z.string().nullish(),
});
const reservationSchema = z.object({
  reservationID: z.string().min(1),
  dateModified: z.string().min(1),
  status: z.enum([
    "not_confirmed",
    "confirmed",
    "canceled",
    "checked_in",
    "checked_out",
    "no_show",
  ]),
  guestName: z.string().nullish(),
  startDate: z.string().min(1),
  endDate: z.string().min(1),
  adults: count.nullish(),
  children: count.nullish(),
  balance: z.union([z.string(), z.number().finite()]).nullish(),
  currency: z.string().nullish(),
  sourceName: z.string().nullish(),
  rooms: z.array(roomSchema).nullish(),
});
const pageSchema = z.object({
  success: z.literal(true),
  data: z.array(reservationSchema),
  total: z.number().optional(),
});
export type CloudbedsReservation = z.infer<typeof reservationSchema>;

export interface FetchOptions {
  baseUrl: string;
  apiKey: string;
  env?: Record<string, string | undefined>;
  /** Only changes since this moment; with none, only stays not yet finished. */
  modifiedFrom: Date | null;
  checkOutFrom: string;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  onProgress?: (done: number, total: number | null) => void;
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Preserve numeric balance lexemes before JSON.parse can round them. String tokens (including
 * guest text containing JSON-looking content) are consumed whole, never rewritten internally. */
export function parseCloudbedsJson(text: string): unknown {
  let previous = "";
  let balanceValue = false;
  const exact = text.replace(
    /"(?:\\.|[^"\\])*"|[{}\[\]:,]|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/g,
    (token) => {
      const replacement = balanceValue && /^-?\d/.test(token) ? JSON.stringify(token) : token;
      balanceValue = previous === "balance" && token === ":";
      previous = token.startsWith('"') ? JSON.parse(token) : token;
      return replacement;
    },
  );
  return JSON.parse(exact);
}

export async function fetchReservations(options: FetchOptions) {
  const env = options.env ?? process.env;
  let loopback = false;
  try {
    loopback = ["127.0.0.1", "localhost", "[::1]"].includes(new URL(options.baseUrl).hostname);
  } catch {
    /* Invalid URLs never reach fetch. */
  }
  if (
    !loopback &&
    (options.baseUrl !== CLOUDBEDS_LIVE_BASE_URL ||
      isDemoMode(env) ||
      !["staging", "live"].includes(env.POSADA_ENV_MODE ?? "") ||
      env.POSADA_CLOUDBEDS_MODE !== "live" ||
      !z.uuid().safeParse(env.POSADA_CLOUDBEDS_PROPERTY_ID).success ||
      env.POSADA_CLOUDBEDS_MODIFIED_TIMEZONE !== "UTC")
  )
    throw new CloudbedsError("environment_blocked", 0);
  const fetcher = options.fetchImpl ?? fetch;
  const sleep = options.sleep ?? wait;
  const reservations: CloudbedsReservation[] = [];
  const seen = new Set<string>();
  let requests = 0;

  for (let page = 1; ; page += 1) {
    if (page > MAX_PAGES) throw new CloudbedsError("too_many_pages", requests);
    if (page > 1) await sleep(MIN_REQUEST_INTERVAL_MS);
    const query = new URLSearchParams({
      pageNumber: String(page),
      pageSize: String(PAGE_SIZE),
      includeAllRooms: "true",
    });
    if (options.modifiedFrom) query.set("modifiedFrom", options.modifiedFrom.toISOString());
    else query.set("checkOutFrom", options.checkOutFrom);

    let response: Response;
    requests += 1;
    try {
      response = await fetcher(`${options.baseUrl}/getReservations?${query}`, {
        headers: { "x-api-key": options.apiKey, accept: "application/json" },
        signal: AbortSignal.timeout(20_000),
      });
    } catch {
      throw new CloudbedsError("network", requests);
    }
    if (response.status === 429) throw new CloudbedsError("rate_limited", requests);
    if (response.status === 401 || response.status === 403) {
      throw new CloudbedsError("rejected_key", requests);
    }
    if (!response.ok) throw new CloudbedsError("provider_error", requests);

    let parsed: z.infer<typeof pageSchema>;
    try {
      parsed = pageSchema.parse(parseCloudbedsJson(await response.text()));
    } catch {
      throw new CloudbedsError("bad_response", requests);
    }
    for (const row of parsed.data) {
      if (seen.has(row.reservationID)) throw new CloudbedsError("bad_response", requests);
      seen.add(row.reservationID);
      reservations.push(row);
    }
    options.onProgress?.(reservations.length, parsed.total ?? null);
    const finished =
      parsed.data.length === 0 ||
      parsed.data.length < PAGE_SIZE ||
      (parsed.total !== undefined && reservations.length >= parsed.total);
    if (finished) return { reservations, requests };
  }
}
