import { z } from "zod";
import type { Actor } from "@/contracts/access";
import { isLocalDate } from "@/contracts/dates";
import { authorize } from "@/modules/access";
import type { SqlQueryable } from "../postgres-repository";
import type { NestizClient } from "./client";

const localDate = z.string().refine(isLocalDate);
const bookingPage = z.object({
  data: z.array(
    z.object({
      id: z.string().min(1).max(100),
      ota_reservation_code: z.string().max(100).nullish(),
      platform: z.string().min(1).max(40),
      status: z.enum(["confirmed", "cancelled"]),
      listing_id: z.string().min(1).max(64),
      property_id: z.string().nullish(),
      arrival: localDate,
      departure: localDate,
      rooms: z.number().int().min(1).max(50).nullish(),
      revision: z.number().int().positive(),
    }),
  ),
  has_more: z.boolean(),
  next_cursor: z.string().nullish(),
});
const listingSchema = z.object({ property_id: z.string().min(1) });

const cutoverResult = z.object({
  counts: z.record(z.string(), z.number().int().nonnegative()),
  token: z.string().length(64),
  changed: z.boolean().optional(),
  applied: z.boolean().optional(),
  queued: z.number().int().nonnegative().optional(),
});
export type CutoverResult = z.infer<typeof cutoverResult>;

class NestizCutoverError extends Error {
  override name = "NestizCutoverError";
}

export async function prepareNestizCutover(input: {
  actor: Actor;
  sql: SqlQueryable;
  client: NestizClient;
  accountRef: string;
  listings: string[];
  expected?: string;
}): Promise<CutoverResult> {
  const { actor, sql, client, accountRef, expected } = input;
  if (actor.role !== "owner" || !authorize(actor, "integrations.manage")) {
    throw new NestizCutoverError("Solo el propietario puede preparar el cambio a Nestiz.");
  }
  const listings = [...new Set(input.listings)].sort();
  const properties = new Set<string>();
  for (const listing of listings) {
    const res = await client.request("GET", `/listings/${encodeURIComponent(listing)}`);
    const parsed = listingSchema.safeParse(res.json);
    if (res.result.kind !== "response" || res.result.status !== 200 || !parsed.success) {
      throw new NestizCutoverError(
        "No se pudo verificar el mapeo en Nestiz. Revise la conexión de prueba.",
      );
    }
    properties.add(parsed.data.property_id);
  }
  if (properties.size > 1) {
    throw new NestizCutoverError(
      "Los tipos de habitación mapeados deben pertenecer a un solo hotel de Nestiz.",
    );
  }

  type Booking = z.infer<typeof bookingPage>["data"][number];
  const bookings = new Map<
    string,
    {
      id: string;
      code: string | null;
      platform: string;
      status: Booking["status"];
      listing: string;
      arrival: string;
      departure: string;
      rooms: number;
      revision: number;
    }
  >();
  if (listings.length) {
    const cursors = new Set<string>();
    let cursor: string | null = null;
    for (;;) {
      const query = new URLSearchParams({ limit: "100", property_id: [...properties][0]! });
      if (cursor) query.set("cursor", cursor);
      const res = await client.request("GET", `/bookings?${query}`);
      const page = bookingPage.safeParse(res.json);
      if (res.result.kind !== "response" || res.result.status !== 200 || !page.success) {
        throw new NestizCutoverError("No se pudo leer la lista completa de reservas de Nestiz.");
      }
      for (const booking of page.data.data) {
        if (booking.platform === "direct") continue;
        const owned = booking.property_id
          ? properties.has(booking.property_id)
          : listings.includes(booking.listing_id);
        if (!owned) continue;
        const previous = bookings.get(booking.id);
        if (previous && previous.revision > booking.revision) continue;
        bookings.set(booking.id, {
          id: booking.id,
          code: booking.ota_reservation_code?.trim() || null,
          platform: booking.platform,
          status: booking.status,
          listing: booking.listing_id,
          arrival: booking.arrival,
          departure: booking.departure,
          rooms: booking.rooms ?? 1,
          revision: booking.revision,
        });
      }
      if (!page.data.has_more) break;
      cursor = page.data.next_cursor ?? null;
      if (!cursor || cursors.has(cursor)) {
        throw new NestizCutoverError("Nestiz no permitió recorrer la lista completa de reservas.");
      }
      cursors.add(cursor);
    }
  }

  const { rows } = await sql.query(
    "select public.nestiz_prepare_cutover($1, $2, $3, $4, $5::jsonb, $6) as result",
    [
      actor.property.id,
      accountRef,
      actor.userId,
      listings,
      JSON.stringify([...bookings.values()]),
      expected ?? null,
    ],
  );
  return cutoverResult.parse((rows[0] as { result: unknown } | undefined)?.result);
}
