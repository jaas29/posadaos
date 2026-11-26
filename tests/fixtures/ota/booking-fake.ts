// Fake Booking.com connectivity server (TEST FIXTURE ONLY; fictional data; ASSUMED shapes).
import { startFakeHttp, type FakeHttp } from "./fake-http";

export interface FakeBookingReservation {
  reservation_id: string;
  status: "new" | "modified" | "cancelled";
  last_modified: string;
  guest: { first_name: string; last_name: string; email?: string; telephone?: string };
  rooms: {
    room_id: string;
    rate_id?: string;
    arrival_date: string;
    departure_date: string;
    number_of_adults: number;
    number_of_children?: number;
  }[];
  total_price?: { amount: string; currency: string };
  remarks?: string;
}

export interface FakeBookingMessage {
  message_id: string;
  conversation: { conversation_id: string; conversation_reference?: string };
  content: string;
  sender: { participant_type: "GUEST" | "PROPERTY"; metadata?: { name?: string } };
  timestamp: string;
}

export interface FakeBooking extends FakeHttp {
  token: string;
  queueReservation(r: FakeBookingReservation): void;
  queueMessage(m: FakeBookingMessage): void;
  pendingReservations(): FakeBookingReservation[];
  acked: string[];
  sent: { hotelId: string; conversationId: string; content: string; messageId: string }[];
  xmlPosts(path: string): string[];
  reset(): void;
}

export async function startFakeBooking(token = "token-booking-ficticio"): Promise<FakeBooking> {
  let reservations: FakeBookingReservation[] = [];
  let messages: FakeBookingMessage[] = [];
  const acked: string[] = [];
  const sent: FakeBooking["sent"] = [];
  let seq = 0;
  const http = await startFakeHttp(token, (req) => {
    if (req.method === "POST" && req.path.startsWith("/ota/")) {
      const root = req.path.slice(5);
      return {
        status: 200,
        type: "application/xml",
        body: `<?xml version="1.0"?><${root}RS xmlns="http://www.opentravel.org/OTA/2003/05"><Success/></${root}RS>`,
      };
    }
    if (req.method === "GET" && req.path === "/json/reservations") {
      return { status: 200, body: JSON.stringify({ reservations }) };
    }
    if (req.method === "POST" && req.path === "/json/reservations/ack") {
      const ids = (JSON.parse(req.body) as { reservations: string[] }).reservations;
      acked.push(...ids);
      reservations = reservations.filter(
        (r) => !ids.includes(`${r.reservation_id}@${Date.parse(r.last_modified)}`),
      );
      return { status: 200, body: "{}" };
    }
    if (req.method === "GET" && req.path === "/messages/latest") {
      return { status: 200, body: JSON.stringify({ data: { messages } }) };
    }
    if (req.method === "PUT" && req.path === "/messages/latest") {
      const ids = (JSON.parse(req.body) as { message_ids: string[] }).message_ids;
      messages = messages.filter((m) => !ids.includes(m.message_id));
      return { status: 200, body: "{}" };
    }
    const conv = /^\/properties\/([^/]+)\/conversations\/([^/]+)$/.exec(req.path);
    if (req.method === "POST" && conv) {
      seq += 1;
      const messageId = `bmsg-${seq}`;
      sent.push({
        hotelId: decodeURIComponent(conv[1]!),
        conversationId: decodeURIComponent(conv[2]!),
        content: (JSON.parse(req.body) as { message: { content: string } }).message.content,
        messageId,
      });
      return { status: 200, body: JSON.stringify({ data: { message_id: messageId } }) };
    }
    return { status: 404, body: "{}" };
  });
  return Object.assign(http, {
    token,
    acked,
    sent,
    queueReservation(r: FakeBookingReservation) {
      reservations = reservations.filter(
        (x) => x.reservation_id !== r.reservation_id || x.last_modified !== r.last_modified,
      );
      reservations.push(r);
    },
    queueMessage(m: FakeBookingMessage) {
      messages.push(m);
    },
    pendingReservations: () => reservations,
    reset() {
      reservations = [];
      messages = [];
      acked.length = 0;
      sent.length = 0;
      http.requests.length = 0;
    },
    xmlPosts: (path: string) =>
      http.requests.filter((r) => r.method === "POST" && r.path === path).map((r) => r.body),
  });
}
