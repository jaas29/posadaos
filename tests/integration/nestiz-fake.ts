// Local fake of the documented Nestiz API v1 (https://nestiz.fr/editeurs/docs), loopback only,
// fictional data only. It plays both Nestiz and the simulated platforms ("sandbox"): tests
// create/modify/cancel platform bookings through helper methods, exactly like
// POST/PATCH /sandbox/bookings would.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";

export interface FakeBooking {
  id: string;
  object: "booking";
  mode: "test";
  listing_id: string;
  property_id: string | null;
  platform: string;
  status: "confirmed" | "cancelled";
  arrival: string;
  departure: string;
  guest: { name: string; email: string | null; phone: string | null };
  adults: number;
  children: number;
  rooms: number;
  rate_plan_id: string;
  amount: number;
  currency: string;
  ota_reservation_code: string | null;
  notes: string | null;
  revision: number;
}

export interface NestizFake {
  url: string;
  close(): Promise<void>;
  /** A room type (listing) of a Nestiz property; property defaults to "prop_fake". */
  addListing(id: string, units: number, propertyId?: string): void;
  calendarCalls: { listingId: string; ranges: Record<string, unknown>[] }[];
  bookings: Map<string, FakeBooking>;
  requests: { method: string; path: string }[];
  /** Next n API responses are 429 with Retry-After: 0. */
  inject429(n: number): void;
  /** Next n API requests have their connection dropped (lost response). */
  injectDrop(n: number): void;
  otaBooking(input: {
    listingId: string;
    platform?: string;
    arrival: string;
    departure: string;
    adults?: number;
    children?: number;
    rooms?: number;
    guestName?: string;
    amount?: number;
  }): FakeBooking;
  modifyOta(
    id: string,
    patch: Partial<Pick<FakeBooking, "arrival" | "departure" | "adults">>,
  ): FakeBooking;
  cancelOta(id: string): FakeBooking;
}

function nightsOf(arrival: string, departure: string): string[] {
  const out: string[] = [];
  for (
    let d = new Date(`${arrival}T00:00:00Z`);
    d < new Date(`${departure}T00:00:00Z`);
    d.setUTCDate(d.getUTCDate() + 1)
  ) {
    out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

export async function startNestizFake(): Promise<NestizFake> {
  const bookings = new Map<string, FakeBooking>();
  const updatedSeq = new Map<string, number>();
  const listings = new Map<string, number>();
  const listingProperty = new Map<string, string>();
  const idem = new Map<string, { status: number; body: unknown }>();
  const calendarCalls: NestizFake["calendarCalls"] = [];
  const requests: NestizFake["requests"] = [];
  let seq = 0;
  let next429 = 0;
  let nextDrop = 0;
  let idCounter = 0;

  const touch = (b: FakeBooking) => updatedSeq.set(b.id, ++seq);
  const newId = (prefix: string) => `${prefix}_${(++idCounter).toString().padStart(6, "0")}`;

  function availableFor(
    listingId: string,
    arrival: string,
    departure: string,
    rooms: number,
    ignoreId?: string,
  ) {
    const units = listings.get(listingId) ?? 0;
    for (const night of nightsOf(arrival, departure)) {
      let used = 0;
      for (const b of bookings.values()) {
        if (b.id === ignoreId || b.status !== "confirmed" || b.listing_id !== listingId) continue;
        if (b.arrival <= night && night < b.departure) used += b.rooms;
      }
      if (used + rooms > units) return false;
    }
    return true;
  }

  function send(res: ServerResponse, status: number, body: unknown) {
    res.writeHead(status, {
      "Content-Type": "application/json",
      "Retry-After": status === 429 ? "0" : "",
    });
    res.end(JSON.stringify(body));
  }
  const err = (res: ServerResponse, status: number, code: string) =>
    send(res, status, { error: { code, message: code } });

  async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const text = Buffer.concat(chunks).toString("utf8");
    return text ? (JSON.parse(text) as Record<string, unknown>) : {};
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const path = url.pathname.replace(/^\/api\/v1/, "");
    requests.push({ method: req.method ?? "", path });
    if (nextDrop > 0) {
      nextDrop -= 1;
      req.socket.destroy();
      return;
    }
    if (!(req.headers.authorization ?? "").startsWith("Bearer nz_test_"))
      return err(res, 401, "unauthorized");
    if (next429 > 0) {
      next429 -= 1;
      return err(res, 429, "rate_limited");
    }
    const body = req.method === "GET" ? {} : await readBody(req);
    const key = req.headers["idempotency-key"];
    if (typeof key === "string" && idem.has(key)) {
      const prev = idem.get(key)!;
      return send(res, prev.status, prev.body);
    }
    const remember = (status: number, out: unknown) => {
      if (typeof key === "string" && status >= 200 && status < 300)
        idem.set(key, { status, body: out });
      send(res, status, out);
    };

    let m: RegExpMatchArray | null;
    if (req.method === "GET" && path === "/bookings") {
      const cursor = Number(url.searchParams.get("cursor") ?? "0") || 0;
      const limit = Number(url.searchParams.get("limit") ?? "50");
      const sorted = [...bookings.values()]
        .map((b) => ({ b, s: updatedSeq.get(b.id)! }))
        .filter((x) => x.s > cursor)
        .sort((a, b) => a.s - b.s);
      const page = sorted.slice(0, limit);
      return send(res, 200, {
        object: "list",
        data: page.map((x) => x.b),
        has_more: sorted.length > limit,
        next_cursor: String(page.length ? page[page.length - 1]!.s : cursor),
      });
    }
    if (req.method === "GET" && (m = path.match(/^\/listings\/([^/]+)$/))) {
      const units = listings.get(m[1]!);
      if (units === undefined) return err(res, 404, "not_found");
      return send(res, 200, {
        id: m[1],
        object: "listing",
        property_id: listingProperty.get(m[1]!) ?? "prop_fake",
        units,
      });
    }
    if (req.method === "GET" && (m = path.match(/^\/bookings\/([^/]+)$/))) {
      const b = bookings.get(m[1]!);
      return b ? send(res, 200, b) : err(res, 404, "not_found");
    }
    if (req.method === "POST" && path === "/bookings") {
      const listingId = String(body.listing_id ?? "");
      if (!listings.has(listingId)) return err(res, 404, "not_found");
      const rooms = Number(body.rooms ?? 1);
      if (!availableFor(listingId, String(body.arrival), String(body.departure), rooms)) {
        return err(res, 409, "not_available");
      }
      const b: FakeBooking = {
        id: newId("bk"),
        object: "booking",
        mode: "test",
        listing_id: listingId,
        property_id: "prop_fake",
        platform: "direct",
        status: "confirmed",
        arrival: String(body.arrival),
        departure: String(body.departure),
        guest: { name: String(body.guest_name ?? "Huésped"), email: null, phone: null },
        adults: Number(body.adults ?? 2),
        children: Number(body.children ?? 0),
        rooms,
        rate_plan_id: "standard",
        amount: 0,
        currency: "USD",
        ota_reservation_code: (body.reference as string) ?? null,
        notes: null,
        revision: 1,
      };
      bookings.set(b.id, b);
      touch(b);
      return remember(201, b);
    }
    if (req.method === "PATCH" && (m = path.match(/^\/bookings\/([^/]+)$/))) {
      const b = bookings.get(m[1]!);
      if (!b) return err(res, 404, "not_found");
      if (b.platform !== "direct") return err(res, 409, "not_direct");
      const next = { ...b, ...body } as FakeBooking;
      if (!availableFor(b.listing_id, next.arrival, next.departure, next.rooms, b.id))
        return err(res, 409, "not_available");
      Object.assign(b, {
        arrival: next.arrival,
        departure: next.departure,
        adults: next.adults,
        children: next.children,
        rooms: next.rooms,
        revision: b.revision + 1,
      });
      touch(b);
      return remember(200, b);
    }
    if (req.method === "POST" && (m = path.match(/^\/bookings\/([^/]+)\/cancel$/))) {
      const b = bookings.get(m[1]!);
      if (!b) return err(res, 404, "not_found");
      if (b.status === "cancelled") return err(res, 409, "conflict");
      b.status = "cancelled";
      b.revision += 1;
      touch(b);
      return remember(200, b);
    }
    if (req.method === "PUT" && (m = path.match(/^\/listings\/([^/]+)\/calendar$/))) {
      if (!listings.has(m[1]!)) return err(res, 404, "not_found");
      const ranges = (body.ranges as Record<string, unknown>[]) ?? [];
      calendarCalls.push({ listingId: m[1]!, ranges });
      return send(res, 200, { object: "calendar_update", nights_updated: ranges.length });
    }
    return err(res, 404, "not_found");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;

  return {
    url: `http://127.0.0.1:${port}/api/v1`,
    close: () => new Promise((r) => server.close(() => r())),
    addListing: (id, units, propertyId = "prop_fake") => {
      listings.set(id, units);
      listingProperty.set(id, propertyId);
    },
    calendarCalls,
    bookings,
    requests,
    inject429: (n) => {
      next429 = n;
    },
    injectDrop: (n) => {
      nextDrop = n;
    },
    otaBooking(input) {
      const b: FakeBooking = {
        id: newId("bk"),
        object: "booking",
        mode: "test",
        listing_id: input.listingId,
        property_id: listingProperty.get(input.listingId) ?? "prop_fake",
        platform: input.platform ?? "booking",
        status: "confirmed",
        arrival: input.arrival,
        departure: input.departure,
        guest: {
          name: input.guestName ?? "Huésped Ficticio OTA",
          email: "ficticio@example.test",
          phone: null,
        },
        adults: input.adults ?? 2,
        children: input.children ?? 0,
        rooms: input.rooms ?? 1,
        rate_plan_id: "standard",
        amount: input.amount ?? 250,
        currency: "USD",
        ota_reservation_code: `OTA${idCounter + 1000}`,
        notes: null,
        revision: 1,
      };
      bookings.set(b.id, b);
      touch(b);
      return b;
    },
    modifyOta(id, patch) {
      const b = bookings.get(id)!;
      Object.assign(b, patch, { revision: b.revision + 1 });
      touch(b);
      return b;
    },
    cancelOta(id) {
      const b = bookings.get(id)!;
      b.status = "cancelled";
      b.revision += 1;
      touch(b);
      return b;
    },
  };
}
