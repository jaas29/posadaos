// Loopback fake of the Cloudbeds getReservations endpoint (TEST AND DEMO ONLY). It imitates the
// shapes in the published v1.3 reference. It is not Cloudbeds, and passing against it does not
// prove the real API behaves the same. All data is fictional.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export interface FakeRoom {
  subReservationID: string;
  roomTypeName: string;
  roomName: string | null;
  adults: string;
  children: string;
  roomCheckIn: string;
  roomCheckOut: string;
  roomStatus: string;
}

export interface FakeReservation {
  reservationID: string;
  dateModified: string;
  status: string;
  guestName: string;
  startDate: string;
  endDate: string;
  adults: string;
  children: string;
  balance: number | string | null;
  currency?: string;
  sourceName: string;
  rooms: FakeRoom[];
}

export const FAKE_API_KEY = "cbat_fake_local_only";

export function fakeReservation(
  over: Partial<FakeReservation> & {
    reservationID: string;
    startDate: string;
    endDate: string;
    roomName?: string | null;
    roomTypeName?: string;
  },
): FakeReservation {
  const { roomName = null, roomTypeName = "Estándar", ...rest } = over;
  return {
    dateModified: new Date().toISOString(),
    status: "confirmed",
    guestName: `Huésped ${over.reservationID}`,
    adults: "2",
    children: "0",
    balance: 0,
    sourceName: "Booking.com",
    rooms: [
      {
        subReservationID: `${over.reservationID}-1`,
        roomTypeName,
        roomName,
        adults: over.adults ?? "2",
        children: over.children ?? "0",
        roomCheckIn: over.startDate,
        roomCheckOut: over.endDate,
        roomStatus: "not_checked_in",
      },
    ],
    ...rest,
  };
}

export interface FakeCloudbeds {
  url: string;
  reservations: FakeReservation[];
  requests: URLSearchParams[];
  /** Next requests answer with this status instead of data. */
  failWith: number | null;
  close(): Promise<void>;
}

export async function startFakeCloudbeds(
  reservations: FakeReservation[] = [],
  port = 0,
): Promise<FakeCloudbeds> {
  const state: FakeCloudbeds = {
    url: "",
    reservations,
    requests: [],
    failWith: null,
    close: async () => undefined,
  };
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (!url.pathname.endsWith("/getReservations")) return send(404, { success: false });
    state.requests.push(url.searchParams);
    if (req.headers["x-api-key"] !== FAKE_API_KEY) return send(401, { success: false });
    if (state.failWith) return send(state.failWith, { success: false });
    const from = url.searchParams.get("modifiedFrom");
    const checkOutFrom = url.searchParams.get("checkOutFrom");
    const all = state.reservations.filter(
      (r) =>
        (!from || new Date(r.dateModified) >= new Date(from)) &&
        (!checkOutFrom || r.endDate >= checkOutFrom),
    );
    const size = Number(url.searchParams.get("pageSize") ?? 100);
    const page = Number(url.searchParams.get("pageNumber") ?? 1);
    const data = all.slice((page - 1) * size, page * size);
    send(200, { success: true, data, count: data.length, total: all.length });
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  state.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1.3`;
  state.close = () => new Promise((resolve) => server.close(() => resolve()));
  return state;
}
