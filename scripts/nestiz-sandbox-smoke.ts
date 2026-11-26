// Nestiz SANDBOX smoke test (manual, not part of CI). TEST KEY ONLY: Booking.com/Expedia are
// simulated by Nestiz and nothing reaches a real platform. Creates (or reuses) a clearly named
// FICTIONAL property in the Nestiz test account, pushes a calendar, simulates a Booking.com
// booking and reads it back. Prints status codes and counts only — never the key or guest data.
//
//   POSADA_NESTIZ_API_KEY="$(security find-generic-password -a posada -s nestiz-test-key -w)" \
//     node --import tsx scripts/nestiz-sandbox-smoke.ts
import { createNestizClient, isTestKey, NESTIZ_DEFAULT_BASE_URL } from "@/modules/channels/nestiz";

const key = process.env.POSADA_NESTIZ_API_KEY?.trim() ?? "";
if (!isTestKey(key)) {
  console.error(
    "Falta POSADA_NESTIZ_API_KEY o no es una clave de prueba (nz_test_…). No se hizo nada.",
  );
  process.exit(1);
}
const client = createNestizClient({ baseUrl: NESTIZ_DEFAULT_BASE_URL, apiKey: key });

type Json = Record<string, unknown>;
const results: string[] = [];
function note(step: string, status: number | string, extra = "") {
  const line = `${step}: ${status}${extra ? ` · ${extra}` : ""}`;
  results.push(line);
  console.log(line);
}
async function call(method: "GET" | "POST" | "PUT" | "PATCH", path: string, body?: unknown) {
  const res = await client.request(method, path, {
    body,
    idempotencyKey: method === "POST" ? crypto.randomUUID() : undefined,
  });
  const status = res.result.kind === "response" ? res.result.status : res.result.kind;
  return { status, json: res.json as Json | null };
}
const errCode = (j: Json | null) =>
  ((j?.error as Json | undefined)?.code as string | undefined) ?? "";

function iso(offset: number) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
}

const ping = await call("GET", "/ping");
note("ping", ping.status, `mode=${String(ping.json?.mode ?? "?")}`);
if (ping.json?.mode !== "test") {
  console.error("La clave no está en modo prueba; se detiene sin crear nada.");
  process.exit(1);
}

const currencies = await call("GET", "/currencies");
const list = ((currencies.json?.data as Json[] | undefined) ?? []) as Json[];
const crc = list.find((c) => c.code === "CRC");
note(
  "currencies",
  currencies.status,
  crc
    ? `CRC decimals=${String(crc.decimals)} bounds=${JSON.stringify(crc.rate_bounds)}`
    : "CRC no listado",
);

// Fictional property, reused by external_id.
const PROP_EXT = "posadaos-smoke-ficticio";
const props = await call("GET", "/properties");
let property = ((props.json?.data as Json[] | undefined) ?? []).find(
  (p) => p.external_id === PROP_EXT,
);
if (!property) {
  const created = await call("POST", "/properties", {
    name: "PosadaOS · Hotel de prueba (ficticio)",
    type: "hotel",
    city: "Ciudad Demo",
    country: "CR",
    currency: crc ? "CRC" : "USD",
    timezone: "America/Costa_Rica",
    external_id: PROP_EXT,
  });
  note("create property", created.status, errCode(created.json));
  property = created.json ?? undefined;
} else note("property", "reused");
const propertyId = String(property?.id ?? "");
if (!propertyId) process.exit(1);

const types = [
  { ext: "posadaos-smoke-std", name: "Estándar (ficticia)", units: 3, rate: crc ? 45000 : 80 },
  { ext: "posadaos-smoke-sup", name: "Superior (ficticia)", units: 2, rate: crc ? 60000 : 100 },
];
const listingIds: string[] = [];
for (const t of types) {
  const found = await call("GET", `/listings?external_id=${encodeURIComponent(t.ext)}`);
  let listing = ((found.json?.data as Json[] | undefined) ?? [])[0];
  if (!listing) {
    const created = await call("POST", "/listings", {
      name: t.name,
      property_id: propertyId,
      units: t.units,
      max_guests: 4,
      external_id: t.ext,
    });
    note(`create listing ${t.ext}`, created.status, errCode(created.json));
    listing = created.json ?? undefined;
  }
  const id = String(listing?.id ?? "");
  listingIds.push(id);
  const cal = await call("PUT", `/listings/${id}/calendar`, {
    ranges: [{ from: iso(0), to: iso(330), rate: t.rate, min_stay: 1, closed: false }],
  });
  note(`full calendar ${t.ext}`, cal.status, errCode(cal.json));
}

// Simulated Booking.com connection (any hotel_id in test mode).
const conn = await call("POST", `/listings/${listingIds[0]}/channels`, {
  channel: "booking",
  hotel_id: "9999999",
});
note("connect booking (simulated)", conn.status, errCode(conn.json));
const options = await call("GET", `/listings/${listingIds[0]}/channels/booking/options`);
const option = ((options.json?.data as Json[] | undefined) ?? [])[0];
if (option?.id) {
  const act = await call("POST", `/listings/${listingIds[0]}/channels/booking/activate`, {
    option_id: option.id,
  });
  note("activate booking (simulated)", act.status, errCode(act.json));
} else note("booking options", options.status, errCode(options.json));

// Simulated platform booking, then read it back through the cursor.
const sim = await call("POST", "/sandbox/bookings", {
  listing_id: listingIds[0],
  platform: "booking",
  arrival: iso(20),
  departure: iso(22),
  adults: 2,
  guest: { name: "Test Guest" },
});
note(
  "sandbox booking",
  sim.status,
  `${errCode(sim.json)} revision=${String(sim.json?.revision ?? "-")} rooms=${String(sim.json?.rooms ?? "-")} currency=${String(sim.json?.currency ?? "-")}`,
);
const bookings = await call("GET", `/bookings?property_id=${propertyId}&limit=5`);
note(
  "read bookings",
  bookings.status,
  `count=${((bookings.json?.data as unknown[]) ?? []).length}`,
);

// A direct booking (how PosadaOS mirrors its own stays), then cancel it.
const direct = await call("POST", "/bookings", {
  listing_id: listingIds[1],
  arrival: iso(25),
  departure: iso(27),
  guest_name: "Reserva directa R-PRUEBA",
  reference: "R-PRUEBA",
});
note("direct booking", direct.status, errCode(direct.json));
if (direct.json?.id) {
  const cancel = await call("POST", `/bookings/${String(direct.json.id)}/cancel`);
  note("cancel direct", cancel.status, errCode(cancel.json));
}

const checklist = await call("GET", "/checklist");
note(
  "checklist",
  checklist.status,
  `done=${String(checklist.json?.done ?? "?")}/${String(checklist.json?.total ?? "?")} ready_for_live=${String(checklist.json?.ready_for_live ?? "?")}`,
);
console.log(
  `\nResumen (${results.length} pasos). Nada se envió a plataformas reales (modo prueba).`,
);
