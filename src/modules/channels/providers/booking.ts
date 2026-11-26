// Booking.com adapter (P14). NOT CERTIFIED AND NEVER CONNECTED TO BOOKING.COM.
//
// Verified against the public connectivity overview (developers.booking.com/connectivity/docs,
// read 2026-11-03): the APIs use OTA 2003B, B.XML and JSON; requests are HTTPS (TLS 1.2) with a
// bearer token in the examples; ARI pages exist for availability ("ari") and prices
// ("ota-rateamountnotif"); partners load at least a full year of ARI; reservations are a
// "sequence of requests" on a separate secure host ("reservation retrieval and confirmation");
// guest messages are a separate connection type; HTTP 429 above per-minute limits.
//
// ASSUMED (each marked "ASSUMED" below and listed in docs/reports/P14.md): every endpoint
// path, every element/attribute/field name, the reservation pull + acknowledgement flow, the
// message pull/confirm/send flow, response success/error markers and how versions are read.
// The adapter only ever talks to the configured loopback fake server (see ota/runtime.ts).
import {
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

const OTA_NS = "http://www.opentravel.org/OTA/2003/05"; // OTA 2003B namespace (standard)

// ASSUMED paths (relative to the configured endpoint).
export const BOOKING_PATHS = {
  availability: "/ota/OTA_HotelAvailNotif",
  rates: "/ota/OTA_HotelRateAmountNotif",
  reservations: "/json/reservations",
  reservationsAck: "/json/reservations/ack",
  messages: "/messages/latest",
  conversation: (hotelId: string, conversationId: string) =>
    `/properties/${encodeURIComponent(hotelId)}/conversations/${encodeURIComponent(conversationId)}`,
} as const;

function envelope(root: string, echo: string, inner: string) {
  return `<?xml version="1.0" encoding="UTF-8"?>\n<${root}${xmlAttrs({ xmlns: OTA_NS, Version: "1.0", EchoToken: echo })}>${inner}</${root}>`;
}

/** ASSUMED structure: OTA_HotelAvailNotifRQ with one BookingLimit per run of nights. */
export function bookingAvailabilityXml(job: InventoryJob, echo: string): string {
  const messages = runsOf(job.nights, (n) => String(n.available))
    .map(
      (r) =>
        `<AvailStatusMessage${xmlAttrs({ BookingLimit: r.night.available })}><StatusApplicationControl${xmlAttrs(
          { Start: r.start, End: r.end, InvTypeCode: job.externalRoomId },
        )}/></AvailStatusMessage>`,
    )
    .join("");
  return envelope(
    "OTA_HotelAvailNotifRQ",
    echo,
    `<AvailStatusMessages${xmlAttrs({ HotelCode: job.hotelId })}>${messages}</AvailStatusMessages>`,
  );
}

/** ASSUMED structure: restrictions as AvailStatusMessages scoped to the rate plan. */
export function bookingRestrictionsXml(job: RestrictionsJob, echo: string): string {
  const messages = runsOf(job.nights, (n) =>
    JSON.stringify([n.closed, n.minStay, n.maxStay, n.closedToArrival, n.closedToDeparture]),
  )
    .map(({ start, end, night }) => {
      const los = [
        night.minStay
          ? `<LengthOfStay${xmlAttrs({ MinMaxMessageType: "SetMinLOS", Time: night.minStay })}/>`
          : "",
        night.maxStay
          ? `<LengthOfStay${xmlAttrs({ MinMaxMessageType: "SetMaxLOS", Time: night.maxStay })}/>`
          : "",
      ].join("");
      return (
        `<AvailStatusMessage><StatusApplicationControl${xmlAttrs({
          Start: start,
          End: end,
          InvTypeCode: job.externalRoomId,
          RatePlanCode: job.externalRateId,
        })}/>` +
        (los ? `<LengthsOfStay>${los}</LengthsOfStay>` : "") +
        `<RestrictionStatus${xmlAttrs({ Status: night.closed ? "Close" : "Open" })}/>` +
        `<RestrictionStatus${xmlAttrs({ Restriction: "Arrival", Status: night.closedToArrival ? "Close" : "Open" })}/>` +
        `<RestrictionStatus${xmlAttrs({ Restriction: "Departure", Status: night.closedToDeparture ? "Close" : "Open" })}/>` +
        `</AvailStatusMessage>`
      );
    })
    .join("");
  return envelope(
    "OTA_HotelAvailNotifRQ",
    echo,
    `<AvailStatusMessages${xmlAttrs({ HotelCode: job.hotelId })}>${messages}</AvailStatusMessages>`,
  );
}

/** ASSUMED structure: OTA_HotelRateAmountNotifRQ; nights without a price are not sent (closed). */
export function bookingRatesXml(job: RatesJob, echo: string): string {
  const priced = job.nights.filter((n) => n.amountMinor !== null);
  const messages = runsOf(priced, (n) => `${n.amountMinor}/${n.includedOccupancy}`)
    .map(
      ({ start, end, night }) =>
        `<RateAmountMessage><StatusApplicationControl${xmlAttrs({
          Start: start,
          End: end,
          InvTypeCode: job.externalRoomId,
          RatePlanCode: job.externalRateId,
        })}/><Rates><Rate><BaseByGuestAmts><BaseByGuestAmt${xmlAttrs({
          AmountAfterTax: minorToDecimal(night.amountMinor!, job.minorUnitScale),
          CurrencyCode: job.currency,
          NumberOfGuests: night.includedOccupancy,
        })}/></BaseByGuestAmts></Rate></Rates></RateAmountMessage>`,
    )
    .join("");
  return envelope(
    "OTA_HotelRateAmountNotifRQ",
    echo,
    `<RateAmountMessages${xmlAttrs({ HotelCode: job.hotelId })}>${messages}</RateAmountMessages>`,
  );
}

/** ASSUMED: an OTA response carries <Success/> or <Errors>. */
function otaResponseOutcome(body: string): HandlerOutcome {
  if (/<Errors[\s>]/.test(body)) return { kind: "terminal", code: "provider_rejected" };
  if (/<Success\s*\/?>/.test(body)) return { kind: "succeeded" };
  return { kind: "unknown", code: "provider_response_unrecognized" };
}

// ---------------------------------------------------------------------------
// Inbound mapping (ASSUMED JSON field names)
// ---------------------------------------------------------------------------
export function mapBookingReservation(raw: unknown): OtaReservation | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const guest = (r.guest ?? {}) as Record<string, unknown>;
  const price = (r.total_price ?? {}) as Record<string, unknown>;
  const currency = typeof price.currency === "string" ? price.currency : null;
  const totalMinor =
    typeof price.amount === "string" && currency ? decimalToMinor(price.amount, 2) : null;
  const rooms = Array.isArray(r.rooms) ? r.rooms : [];
  const candidate = {
    externalReservationId: String(r.reservation_id ?? ""),
    version: instantVersion(r.last_modified),
    status: r.status,
    guest: {
      fullName: [guest.first_name, guest.last_name]
        .filter((x) => typeof x === "string")
        .join(" ")
        .trim(),
      email: typeof guest.email === "string" ? guest.email : null,
      phone: typeof guest.telephone === "string" ? guest.telephone.slice(0, 40) : null,
    },
    rooms: rooms.map((room) => {
      const x = (room ?? {}) as Record<string, unknown>;
      return {
        externalRoomId: String(x.room_id ?? ""),
        externalRateId: x.rate_id == null ? null : String(x.rate_id),
        arrival: x.arrival_date,
        departure: x.departure_date,
        adults: x.number_of_adults,
        children: x.number_of_children ?? 0,
      };
    }),
    totalMinor,
    currency: totalMinor ? currency : null,
    notes: typeof r.remarks === "string" ? r.remarks.slice(0, 4000) : null,
  };
  const parsed = otaReservationSchema.safeParse(candidate);
  return parsed.success ? parsed.data : null;
}

export function mapBookingMessage(raw: unknown): OtaMessage | "skip" | null {
  if (!raw || typeof raw !== "object") return null;
  const m = raw as Record<string, unknown>;
  const sender = (m.sender ?? {}) as Record<string, unknown>;
  // Only guest-authored messages are intake; our own sent messages are already stored.
  if (sender.participant_type !== "GUEST") return "skip";
  const conversation = (m.conversation ?? {}) as Record<string, unknown>;
  const meta = (sender.metadata ?? {}) as Record<string, unknown>;
  const parsed = otaMessageSchema.safeParse({
    externalConversationId: String(conversation.conversation_id ?? ""),
    externalMessageId: String(m.message_id ?? ""),
    externalReservationId:
      conversation.conversation_reference == null
        ? null
        : String(conversation.conversation_reference),
    body: typeof m.content === "string" ? m.content : "",
    senderDisplay: typeof meta.name === "string" ? meta.name.slice(0, 200) : null,
    occurredAt: typeof m.timestamp === "string" ? m.timestamp : null,
  });
  return parsed.success ? parsed.data : null;
}

// ---------------------------------------------------------------------------
// Connector
// ---------------------------------------------------------------------------
export function createBookingConnector(options: ConnectorOptions): OtaConnector {
  const fetchImpl: FetchLike = options.fetch ?? defaultFetch();
  const base = options.endpoint.replace(/\/$/, "");
  const auth = { Authorization: `Bearer ${options.token}` }; // bearer: verified as documented example

  async function postXml(path: string, xml: string, ctx: HandlerContext): Promise<HandlerOutcome> {
    const result = await otaRequest(
      fetchImpl,
      `${base}${path}`,
      { method: "POST", headers: { ...auth, "Content-Type": "application/xml" }, body: xml },
      timeoutFor(ctx.leaseExpiresAt),
    );
    const classified = classifyHttp(result, { idempotent: true });
    if (classified !== "ok") return classified;
    return otaResponseOutcome(result.kind === "response" ? result.body : "");
  }

  const adapter: OutboundAdapter = {
    provider: "booking",
    capabilities: {
      outboundKinds: new Set([
        "inventory.publish",
        "rates.publish",
        "restrictions.publish",
        "message.send",
      ]),
      // Full-state ARI snapshots are safe to resend; message jobs are reconcile_first anyway.
      idempotentDelivery: true,
    },
    async deliver(job: DispatchedJob, ctx: HandlerContext): Promise<HandlerOutcome> {
      const echo = ctx.jobId;
      switch (job.kind) {
        case "inventory.publish": {
          const p = inventoryJobSchema.safeParse(job.normalized);
          return p.success
            ? postXml(BOOKING_PATHS.availability, bookingAvailabilityXml(p.data, echo), ctx)
            : PAYLOAD_INVALID;
        }
        case "rates.publish": {
          const p = ratesJobSchema.safeParse(job.normalized);
          return p.success
            ? postXml(BOOKING_PATHS.rates, bookingRatesXml(p.data, echo), ctx)
            : PAYLOAD_INVALID;
        }
        case "restrictions.publish": {
          const p = restrictionsJobSchema.safeParse(job.normalized);
          return p.success
            ? postXml(BOOKING_PATHS.availability, bookingRestrictionsXml(p.data, echo), ctx)
            : PAYLOAD_INVALID;
        }
        case "message.send": {
          const p = messageSendJobSchema.safeParse(job.normalized);
          if (!p.success) return PAYLOAD_INVALID;
          const result = await otaRequest(
            fetchImpl,
            `${base}${BOOKING_PATHS.conversation(p.data.hotelId, p.data.conversationId)}`,
            {
              method: "POST",
              headers: { ...auth, "Content-Type": "application/json" },
              body: JSON.stringify({ message: { content: p.data.body } }),
            },
            timeoutFor(ctx.leaseExpiresAt),
          );
          const classified = classifyHttp(result, { idempotent: false });
          if (classified !== "ok") return classified;
          try {
            const body = JSON.parse(result.kind === "response" ? result.body : "") as {
              data?: { message_id?: unknown };
            };
            const id = body.data?.message_id;
            return typeof id === "string" && id.length > 0 && id.length <= 256
              ? { kind: "succeeded", externalRef: id }
              : { kind: "unknown", code: "provider_response_unrecognized" };
          } catch {
            return { kind: "unknown", code: "provider_response_unrecognized" };
          }
        }
        default:
          // reservation.confirm etc.: not a Booking.com capability in this adapter.
          return { kind: "provider_unavailable", code: "capability_unsupported" };
      }
    },
  };

  async function getJson(
    path: string,
  ): Promise<{ ok: true; body: unknown } | { ok: false; code: string }> {
    const result = await otaRequest(fetchImpl, `${base}${path}`, { method: "GET", headers: auth });
    const classified = classifyHttp(result, { idempotent: true });
    if (classified !== "ok")
      return { ok: false, code: classified.kind === "succeeded" ? "unexpected" : classified.code };
    try {
      return { ok: true, body: JSON.parse(result.kind === "response" ? result.body : "") };
    } catch {
      return { ok: false, code: "provider_payload_invalid" };
    }
  }

  async function pull(accountRef: string): Promise<OtaPullResult> {
    const hotel = encodeURIComponent(accountRef);
    const res = await getJson(`${BOOKING_PATHS.reservations}?hotel_id=${hotel}`);
    if (!res.ok) return { status: "failed", code: res.code };
    const msg = await getJson(`${BOOKING_PATHS.messages}?hotel_id=${hotel}`);
    if (!msg.ok) return { status: "failed", code: msg.code };
    const rawReservations = (res.body as { reservations?: unknown }).reservations;
    const rawMessages = (msg.body as { data?: { messages?: unknown } }).data?.messages;
    if (!Array.isArray(rawReservations) || !Array.isArray(rawMessages)) {
      return { status: "failed", code: "provider_payload_invalid" };
    }
    const reservations: OtaReservation[] = [];
    for (const raw of rawReservations) {
      const mapped = mapBookingReservation(raw);
      // A booking that cannot be read is never acknowledged or dropped: the whole pull fails
      // visibly and the provider keeps it for the next pull.
      if (!mapped) return { status: "failed", code: "provider_payload_invalid" };
      reservations.push(mapped);
    }
    const messages: OtaMessage[] = [];
    const messageIds: string[] = [];
    for (const raw of rawMessages) {
      const mapped = mapBookingMessage(raw);
      if (mapped === null) return { status: "failed", code: "provider_payload_invalid" };
      const id = String((raw as { message_id?: unknown }).message_id ?? "");
      if (id) messageIds.push(id);
      if (mapped !== "skip") messages.push(mapped);
    }
    return {
      status: "ok",
      reservations,
      messages,
      receipt: {
        reservationIds: reservations.map((r) => `${r.externalReservationId}@${r.version}`),
        messageIds,
      },
    };
  }

  async function acknowledge(
    accountRef: string,
    receipt: { reservationIds: string[]; messageIds: string[] },
  ) {
    if (receipt.reservationIds.length) {
      const result = await otaRequest(fetchImpl, `${base}${BOOKING_PATHS.reservationsAck}`, {
        method: "POST",
        headers: { ...auth, "Content-Type": "application/json" },
        body: JSON.stringify({ hotel_id: accountRef, reservations: receipt.reservationIds }),
      });
      const c = classifyHttp(result, { idempotent: true });
      if (c !== "ok")
        return { ok: false as const, code: c.kind === "succeeded" ? "unexpected" : c.code };
    }
    if (receipt.messageIds.length) {
      const result = await otaRequest(fetchImpl, `${base}${BOOKING_PATHS.messages}`, {
        method: "PUT",
        headers: { ...auth, "Content-Type": "application/json" },
        body: JSON.stringify({ hotel_id: accountRef, message_ids: receipt.messageIds }),
      });
      const c = classifyHttp(result, { idempotent: true });
      if (c !== "ok")
        return { ok: false as const, code: c.kind === "succeeded" ? "unexpected" : c.code };
    }
    return { ok: true as const };
  }

  return { provider: "booking", adapter, pull, acknowledge };
}
