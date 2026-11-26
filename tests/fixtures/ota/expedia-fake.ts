// Fake Expedia lodging server (TEST FIXTURE ONLY; fictional data; ASSUMED shapes).
import { startFakeHttp, type FakeHttp } from "./fake-http";

export interface FakeExpediaReservation {
  id: string;
  status: "BOOKED" | "MODIFIED" | "CANCELLED";
  lastUpdatedDateTime: string;
  primaryGuest: { firstName: string; lastName: string; emailAddress?: string; phone?: string };
  checkInDate: string;
  checkOutDate: string;
  roomTypeId: string;
  ratePlanId?: string;
  adultCount: number;
  childCount?: number;
  totalAmount?: { amount: string; currencyCode: string };
  specialRequest?: string;
}

export interface FakeExpediaMessage {
  id: string;
  threadId: string;
  reservationId?: string;
  body: string;
  senderRole: "TRAVELER" | "PROPERTY";
  senderName?: string;
  sentDateTime: string;
}

export interface FakeExpedia extends FakeHttp {
  token: string;
  queueReservation(r: FakeExpediaReservation): void;
  queueMessage(m: FakeExpediaMessage): void;
  sent: { propertyId: string; threadId: string; body: string; messageId: string }[];
  confirmations: { propertyId: string; reservationId: string; confirmationCode: string }[];
  arPosts(): string[];
  reset(): void;
}

export async function startFakeExpedia(token = "token-expedia-ficticio"): Promise<FakeExpedia> {
  const reservations: FakeExpediaReservation[] = [];
  const messages: FakeExpediaMessage[] = [];
  const sent: FakeExpedia["sent"] = [];
  const confirmations: FakeExpedia["confirmations"] = [];
  let seq = 0;
  const http = await startFakeHttp(token, (req) => {
    if (req.method === "POST" && req.path === "/eqc/ar") {
      return {
        status: 200,
        type: "application/xml",
        body: `<AvailRateUpdateRS><Success/></AvailRateUpdateRS>`,
      };
    }
    if (req.method === "POST" && req.path === "/supply/lodging/graphql") {
      const { query, variables } = JSON.parse(req.body) as {
        query: string;
        variables: Record<string, unknown>;
      };
      const since = (variables.since as string | null) ?? null;
      if (query.startsWith("query Reservations")) {
        const elements = reservations.filter((r) => !since || r.lastUpdatedDateTime > since);
        return {
          status: 200,
          body: JSON.stringify({ data: { property: { reservations: { elements } } } }),
        };
      }
      if (query.startsWith("query Messages")) {
        const elements = messages.filter((m) => !since || m.sentDateTime > since);
        return {
          status: 200,
          body: JSON.stringify({ data: { property: { messages: { elements } } } }),
        };
      }
      const input = variables.input as Record<string, string>;
      if (query.startsWith("mutation SendMessage")) {
        seq += 1;
        const messageId = `emsg-${seq}`;
        sent.push({
          propertyId: input.propertyId!,
          threadId: input.threadId!,
          body: input.body!,
          messageId,
        });
        return {
          status: 200,
          body: JSON.stringify({ data: { sendMessage: { message: { id: messageId } } } }),
        };
      }
      if (query.startsWith("mutation UpdateReservation")) {
        confirmations.push({
          propertyId: input.propertyId!,
          reservationId: input.reservationId!,
          confirmationCode: input.confirmationCode!,
        });
        return {
          status: 200,
          body: JSON.stringify({
            data: { updateReservation: { reservation: { id: input.reservationId } } },
          }),
        };
      }
      return {
        status: 200,
        body: JSON.stringify({ errors: [{ message: "operación desconocida" }] }),
      };
    }
    return { status: 404, body: "{}" };
  });
  return Object.assign(http, {
    token,
    sent,
    confirmations,
    queueReservation: (r: FakeExpediaReservation) => void reservations.push(r),
    queueMessage: (m: FakeExpediaMessage) => void messages.push(m),
    reset() {
      reservations.length = 0;
      messages.length = 0;
      sent.length = 0;
      confirmations.length = 0;
      http.requests.length = 0;
    },
    arPosts: () => http.requests.filter((r) => r.path === "/eqc/ar").map((r) => r.body),
  });
}
