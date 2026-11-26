// Expedia adapter (P15). NOT CERTIFIED AND NEVER CONNECTED TO EXPEDIA.
//
// Verified against the public Lodging Connectivity Hub (developers.expediagroup.com/supply/
// lodging, read 2026-11-03): reservations can be retrieved on demand and updated through a
// GraphQL API; messaging lets partners "retrieve and send messages to travelers"; property
// status is GraphQL; individual properties cannot connect directly (software-provider route).
//
// ASSUMED (marked "ASSUMED" below and listed in docs/reports/P15.md): the availability/rates
// transport (an XML "AR"-style update, written from general industry knowledge, not from a
// page read for this task), every endpoint path, every GraphQL operation/field name, the
// confirmation-code update, the incremental cursor and the success/error markers. The adapter
// only ever talks to the configured loopback fake server (see ota/runtime.ts).
import {
  confirmJobSchema,
  inventoryJobSchema,
  messageSendJobSchema,
  otaMessageSchema,
  otaReservationSchema,
  ratesJobSchema,
  restrictionsJobSchema,
  type InventoryJob,
  type OtaMessage,
  type OtaPullResult,
  type OtaReservation,
  type RatesJob,
  type RestrictionsJob,
} from "../ota/types";
import {
  defaultFetch,
  PAYLOAD_INVALID,
  type ConnectorOptions,
  type OtaConnector,
} from "../ota/connector";
import { decimalToMinor, instantVersion, minorToDecimal, runsOf, xmlAttrs } from "../ota/format";
import { classifyHttp, otaRequest, timeoutFor, type FetchLike } from "../ota/http";
import type { DispatchedJob, HandlerContext, HandlerOutcome, OutboundAdapter } from "../types";

// ASSUMED paths/namespace.
export const EXPEDIA_PATHS = { ar: "/eqc/ar", graphql: "/supply/lodging/graphql" } as const;
const AR_NS = "http://www.expediaconnect.com/EQC/AR/2011/06";

function arEnvelope(hotelId: string, updates: string) {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<AvailRateUpdateRQ${xmlAttrs({ xmlns: AR_NS })}><Hotel${xmlAttrs({ id: hotelId })}/>${updates}</AvailRateUpdateRQ>`;
}

function update(start: string, end: string, inner: string) {
  return `<AvailRateUpdate><DateRange${xmlAttrs({ from: start, to: end })}/>${inner}</AvailRateUpdate>`;
}

/** ASSUMED structure: room-level total inventory per run of nights. */
export function expediaInventoryXml(job: InventoryJob): string {
  return arEnvelope(
    job.hotelId,
    runsOf(job.nights, (n) => String(n.available))
      .map((r) =>
        update(
          r.start,
          r.end,
          `<RoomType${xmlAttrs({ id: job.externalRoomId })}><Inventory${xmlAttrs({ totalInventoryAvailable: r.night.available })}/></RoomType>`,
        ),
      )
      .join(""),
  );
}

/** ASSUMED structure: per-day rate as an exact decimal (no floating point). */
export function expediaRatesXml(job: RatesJob): string {
  const priced = job.nights.filter((n) => n.amountMinor !== null);
  return arEnvelope(
    job.hotelId,
    runsOf(priced, (n) => `${n.amountMinor}/${n.includedOccupancy}`)
      .map((r) =>
        update(
          r.start,
          r.end,
          `<RoomType${xmlAttrs({ id: job.externalRoomId })}><RatePlan${xmlAttrs({ id: job.externalRateId })}><Rate${xmlAttrs({ currency: job.currency })}><PerOccupancy${xmlAttrs({ rate: minorToDecimal(r.night.amountMinor!, job.minorUnitScale), occupancy: r.night.includedOccupancy })}/></Rate></RatePlan></RoomType>`,
        ),
      )
      .join(""),
  );
}

/** ASSUMED structure: closed flag plus length-of-stay and arrival/departure restrictions. */
export function expediaRestrictionsXml(job: RestrictionsJob): string {
  return arEnvelope(
    job.hotelId,
    runsOf(job.nights, (n) =>
      JSON.stringify([n.closed, n.minStay, n.maxStay, n.closedToArrival, n.closedToDeparture]),
    )
      .map(({ start, end, night }) =>
        update(
          start,
          end,
          `<RoomType${xmlAttrs({ id: job.externalRoomId })}><RatePlan${xmlAttrs({ id: job.externalRateId, closed: night.closed })}><Restrictions${xmlAttrs({ minLOS: night.minStay, maxLOS: night.maxStay, closedToArrival: night.closedToArrival, closedToDeparture: night.closedToDeparture })}/></RatePlan></RoomType>`,
        ),
      )
      .join(""),
  );
}

function arOutcome(body: string): HandlerOutcome {
  if (/<Error[\s>]/.test(body)) return { kind: "terminal", code: "provider_rejected" };
  if (/<Success\s*\/?>/.test(body)) return { kind: "succeeded" };
  return { kind: "unknown", code: "provider_response_unrecognized" };
}

// ASSUMED GraphQL operations.
export const EXPEDIA_QUERIES = {
  reservations: `query Reservations($propertyId: String!, $since: String) { property(id: $propertyId) { reservations(filter: { updatedSince: $since }) { elements { id status lastUpdatedDateTime primaryGuest { firstName lastName emailAddress phone } checkInDate checkOutDate roomTypeId ratePlanId adultCount childCount totalAmount { amount currencyCode } specialRequest } } } }`,
  messages: `query Messages($propertyId: String!, $since: String) { property(id: $propertyId) { messages(filter: { sentSince: $since }) { elements { id threadId reservationId body senderRole senderName sentDateTime } } } }`,
  sendMessage: `mutation SendMessage($input: SendMessageInput!) { sendMessage(input: $input) { message { id } } }`,
  confirm: `mutation UpdateReservation($input: UpdateReservationInput!) { updateReservation(input: $input) { reservation { id confirmationCode } } }`,
} as const;

const STATUS: Record<string, OtaReservation["status"]> = {
  BOOKED: "new",
  MODIFIED: "modified",
  CANCELLED: "cancelled",
};

export function mapExpediaReservation(raw: unknown): OtaReservation | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const guest = (r.primaryGuest ?? {}) as Record<string, unknown>;
  const total = (r.totalAmount ?? {}) as Record<string, unknown>;
  const currency = typeof total.currencyCode === "string" ? total.currencyCode : null;
  const totalMinor =
    typeof total.amount === "string" && currency ? decimalToMinor(total.amount, 2) : null;
  const parsed = otaReservationSchema.safeParse({
    externalReservationId: String(r.id ?? ""),
    version: instantVersion(r.lastUpdatedDateTime),
    status: STATUS[String(r.status)],
    guest: {
      fullName: [guest.firstName, guest.lastName]
        .filter((x) => typeof x === "string")
        .join(" ")
        .trim(),
      email: typeof guest.emailAddress === "string" ? guest.emailAddress : null,
      phone: typeof guest.phone === "string" ? guest.phone.slice(0, 40) : null,
    },
    // ASSUMED: one room per Expedia reservation.
    rooms: [
      {
        externalRoomId: String(r.roomTypeId ?? ""),
        externalRateId: r.ratePlanId == null ? null : String(r.ratePlanId),
        arrival: r.checkInDate,
        departure: r.checkOutDate,
        adults: r.adultCount,
        children: r.childCount ?? 0,
      },
    ],
    totalMinor,
    currency: totalMinor ? currency : null,
    notes: typeof r.specialRequest === "string" ? r.specialRequest.slice(0, 4000) : null,
  });
  return parsed.success ? parsed.data : null;
}

export function mapExpediaMessage(raw: unknown): OtaMessage | "skip" | null {
  if (!raw || typeof raw !== "object") return null;
  const m = raw as Record<string, unknown>;
  if (m.senderRole !== "TRAVELER") return "skip";
  const parsed = otaMessageSchema.safeParse({
    externalConversationId: String(m.threadId ?? ""),
    externalMessageId: String(m.id ?? ""),
    externalReservationId: m.reservationId == null ? null : String(m.reservationId),
    body: typeof m.body === "string" ? m.body : "",
    senderDisplay: typeof m.senderName === "string" ? m.senderName.slice(0, 200) : null,
    occurredAt: typeof m.sentDateTime === "string" ? m.sentDateTime : null,
  });
  return parsed.success ? parsed.data : null;
}

export function createExpediaConnector(options: ConnectorOptions): OtaConnector {
  const fetchImpl: FetchLike = options.fetch ?? defaultFetch();
  const base = options.endpoint.replace(/\/$/, "");
  const auth = { Authorization: `Bearer ${options.token}` }; // ASSUMED auth scheme
  // ASSUMED incremental cursor; in memory only. A restart re-pulls and P13/SQL dedupe absorb it.
  const cursors = new Map<string, { reservations: string | null; messages: string | null }>();

  async function graphql(
    query: string,
    variables: Record<string, unknown>,
    idempotent: boolean,
    timeoutMs?: number,
  ): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; outcome: HandlerOutcome }> {
    const result = await otaRequest(
      fetchImpl,
      `${base}${EXPEDIA_PATHS.graphql}`,
      {
        method: "POST",
        headers: { ...auth, "Content-Type": "application/json" },
        body: JSON.stringify({ query, variables }),
      },
      timeoutMs,
    );
    const classified = classifyHttp(result, { idempotent });
    if (classified !== "ok") return { ok: false, outcome: classified };
    try {
      const body = JSON.parse(result.kind === "response" ? result.body : "") as {
        data?: Record<string, unknown> | null;
        errors?: unknown[];
      };
      if (Array.isArray(body.errors) && body.errors.length > 0) {
        return { ok: false, outcome: { kind: "terminal", code: "provider_rejected" } };
      }
      if (!body.data)
        return { ok: false, outcome: { kind: "unknown", code: "provider_response_unrecognized" } };
      return { ok: true, data: body.data };
    } catch {
      return { ok: false, outcome: { kind: "unknown", code: "provider_response_unrecognized" } };
    }
  }

  async function postAr(xml: string, ctx: HandlerContext): Promise<HandlerOutcome> {
    const result = await otaRequest(
      fetchImpl,
      `${base}${EXPEDIA_PATHS.ar}`,
      { method: "POST", headers: { ...auth, "Content-Type": "application/xml" }, body: xml },
      timeoutFor(ctx.leaseExpiresAt),
    );
    const classified = classifyHttp(result, { idempotent: true });
    if (classified !== "ok") return classified;
    return arOutcome(result.kind === "response" ? result.body : "");
  }

  const adapter: OutboundAdapter = {
    provider: "expedia",
    capabilities: {
      outboundKinds: new Set([
        "inventory.publish",
        "rates.publish",
        "restrictions.publish",
        "message.send",
        "reservation.confirm",
      ]),
      idempotentDelivery: true,
    },
    async deliver(job: DispatchedJob, ctx: HandlerContext): Promise<HandlerOutcome> {
      const timeout = timeoutFor(ctx.leaseExpiresAt);
      switch (job.kind) {
        case "inventory.publish": {
          const p = inventoryJobSchema.safeParse(job.normalized);
          return p.success ? postAr(expediaInventoryXml(p.data), ctx) : PAYLOAD_INVALID;
        }
        case "rates.publish": {
          const p = ratesJobSchema.safeParse(job.normalized);
          return p.success ? postAr(expediaRatesXml(p.data), ctx) : PAYLOAD_INVALID;
        }
        case "restrictions.publish": {
          const p = restrictionsJobSchema.safeParse(job.normalized);
          return p.success ? postAr(expediaRestrictionsXml(p.data), ctx) : PAYLOAD_INVALID;
        }
        case "message.send": {
          const p = messageSendJobSchema.safeParse(job.normalized);
          if (!p.success) return PAYLOAD_INVALID;
          const r = await graphql(
            EXPEDIA_QUERIES.sendMessage,
            {
              input: {
                propertyId: p.data.hotelId,
                threadId: p.data.conversationId,
                body: p.data.body,
              },
            },
            false,
            timeout,
          );
          if (!r.ok) return r.outcome;
          const id = (r.data.sendMessage as { message?: { id?: unknown } } | undefined)?.message
            ?.id;
          return typeof id === "string" && id.length > 0 && id.length <= 256
            ? { kind: "succeeded", externalRef: id }
            : { kind: "unknown", code: "provider_response_unrecognized" };
        }
        case "reservation.confirm": {
          const p = confirmJobSchema.safeParse(job.normalized);
          if (!p.success) return PAYLOAD_INVALID;
          const r = await graphql(
            EXPEDIA_QUERIES.confirm,
            {
              input: {
                propertyId: p.data.hotelId,
                reservationId: p.data.externalReservationId,
                confirmationCode: p.data.confirmationCode,
              },
            },
            true,
            timeout,
          );
          return r.ok ? { kind: "succeeded", externalRef: p.data.confirmationCode } : r.outcome;
        }
        default:
          return { kind: "provider_unavailable", code: "capability_unsupported" };
      }
    },
  };

  async function pull(accountRef: string): Promise<OtaPullResult> {
    const cursor = cursors.get(accountRef) ?? { reservations: null, messages: null };
    const res = await graphql(
      EXPEDIA_QUERIES.reservations,
      { propertyId: accountRef, since: cursor.reservations },
      true,
    );
    if (!res.ok)
      return { status: "failed", code: "code" in res.outcome ? res.outcome.code : "unexpected" };
    const msg = await graphql(
      EXPEDIA_QUERIES.messages,
      { propertyId: accountRef, since: cursor.messages },
      true,
    );
    if (!msg.ok)
      return { status: "failed", code: "code" in msg.outcome ? msg.outcome.code : "unexpected" };
    const property = res.data.property as { reservations?: { elements?: unknown } } | undefined;
    const mproperty = msg.data.property as { messages?: { elements?: unknown } } | undefined;
    const rawReservations = property?.reservations?.elements;
    const rawMessages = mproperty?.messages?.elements;
    if (!Array.isArray(rawReservations) || !Array.isArray(rawMessages)) {
      return { status: "failed", code: "provider_payload_invalid" };
    }
    const reservations: OtaReservation[] = [];
    for (const raw of rawReservations) {
      const mapped = mapExpediaReservation(raw);
      if (!mapped) return { status: "failed", code: "provider_payload_invalid" };
      reservations.push(mapped);
    }
    const messages: OtaMessage[] = [];
    const messageIds: string[] = [];
    for (const raw of rawMessages) {
      const mapped = mapExpediaMessage(raw);
      if (mapped === null) return { status: "failed", code: "provider_payload_invalid" };
      messageIds.push(String((raw as { sentDateTime?: unknown }).sentDateTime ?? ""));
      if (mapped !== "skip") messages.push(mapped);
    }
    const latest = (values: (string | null | undefined)[], previous: string | null) =>
      values.reduce<string | null>((acc, v) => (v && (!acc || v > acc) ? v : acc), previous);
    return {
      status: "ok",
      reservations,
      messages,
      receipt: {
        // Cursor values to advance after durable intake (Expedia has no acknowledgement call).
        reservationIds: [
          latest(
            rawReservations.map((r) => (r as { lastUpdatedDateTime?: string }).lastUpdatedDateTime),
            cursor.reservations,
          ) ?? "",
        ],
        messageIds: [latest(messageIds, cursor.messages) ?? ""],
      },
    };
  }

  async function acknowledge(
    accountRef: string,
    receipt: { reservationIds: string[]; messageIds: string[] },
  ) {
    cursors.set(accountRef, {
      reservations: receipt.reservationIds[0] || null,
      messages: receipt.messageIds[0] || null,
    });
    return { ok: true as const };
  }

  return { provider: "expedia", adapter, pull, acknowledge };
}
