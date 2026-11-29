import { randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { emailJobSchema } from "@/modules/email";
import type { Json } from "@/platform/supabase/database.types";
import {
  bookingDate,
  bookingPlan,
  bookingPolicies,
  bookingRooms,
  bookingSlug,
  bookingType,
  clearDirectBooking,
  prepareDirectBooking,
} from "../fixtures/direct-booking";
import { adminDb, anonClient, signedIn, USERS, VOLCAN } from "./helpers";

const db = adminDb();
const slug = bookingSlug;
const guest = {
  name: "Huésped Web Ficticio",
  email: "cliente-web@example.test",
  phone: "+506 0000-0010",
  country: "Costa Rica",
  notes: "Prueba",
  privacy: true,
  marketing: false,
};
let owner: Awaited<ReturnType<typeof signedIn>>;
let reception: typeof owner;
let runtime: pg.Pool;

beforeAll(async () => {
  await clearDirectBooking(db);
  await prepareDirectBooking(db);
  owner = await signedIn(USERS.owner);
  reception = await signedIn(USERS.reception);
  const password = randomBytes(24).toString("hex");
  await db.query(`alter role posada_runtime login password '${password}'`);
  const url = new URL(process.env.POSADA_LOCAL_DB_URL!);
  url.username = "posada_runtime";
  url.password = password;
  runtime = new pg.Pool({ connectionString: url.href, max: 2 });
});
afterAll(async () => {
  try {
    if (runtime) {
      await runtime.end();
      await db.query("alter role posada_runtime nologin password null");
    }
    await clearDirectBooking(db);
  } finally {
    await db.end();
  }
});

async function runtimeCall<T>(sql: string, args: unknown[]) {
  const result = await runtime.query<{ value: T }>(sql, args);
  return result.rows[0]!.value;
}

const ownerSettings = (revision: number, enabled: boolean, status = "pending") => ({
  p_property_id: VOLCAN,
  p_revision: revision,
  p_enabled: enabled,
  p_booking_status: status,
  p_rate_plan_id: bookingPlan,
  p_max_rooms: 2,
  p_max_nights: 3,
  p_policies: bookingPolicies as Json,
  p_rooms: bookingRooms as Json,
  p_acknowledge: true,
});
const publicPage = () => runtimeCall("select private.direct_booking_page($1) as value", [slug]);
const search = (offset: number, rooms = 1) =>
  runtimeCall<{ id: string; options: { quote: { total_minor: string } }[] }>(
    "select private.direct_booking_search($1,$2,$3,2,0,$4) as value",
    [slug, bookingDate(offset), bookingDate(offset + 1), rooms],
  );
const submit = (id: string, input = guest, email = false) =>
  runtimeCall<{ receipt: string; replayed: boolean }>(
    "select private.direct_booking_submit($1,$2,$3,$4,'es',$5,$6) as value",
    [slug, id, bookingType, input, email ? "demo-volcan-correo" : null, email ? "local" : null],
  );

async function pastFillTime(...ids: string[]) {
  await db.query(
    "update private.direct_booking_offers set created_at=now()-interval '4 seconds' where id=any($1)",
    [ids],
  );
}

describe("reservas directas públicas", () => {
  it("is closed by default, blocks anon reads and only lets the owner activate", async () => {
    expect(await publicPage()).toBeNull();
    expect(await search(0)).toBeNull();
    const anon = anonClient();
    for (const table of ["reservations", "guests", "rate_nights"] as const) {
      const response = await anon.from(table).select("*");
      expect(response.data?.length ?? 0).toBe(0);
    }
    await expect(
      runtimeCall("select count(*) as value from private.direct_booking_settings", []),
    ).rejects.toMatchObject({ code: "42501" });
    expect(
      (await reception.client.rpc("save_direct_booking_settings", ownerSettings(0, true))).error
        ?.message,
    ).toBe("permission_denied");
    expect(
      (
        await owner.client.rpc("save_direct_booking_settings", {
          ...ownerSettings(0, true),
          p_acknowledge: false,
        })
      ).error?.message,
    ).toBe("activation_requirements");
    expect(
      (await owner.client.rpc("save_direct_booking_settings", ownerSettings(0, true))).error,
    ).toBeNull();
    expect(await publicPage()).toMatchObject({ status: "pending" });
  });

  it("requires time and consent, then books once and stores the canonical accepted price and consent", async () => {
    const offer = await search(0);
    expect(offer.options[0]?.quote.total_minor).toBe("4500000");
    await expect(submit(offer.id)).rejects.toMatchObject({ message: "fill_time" });
    await pastFillTime(offer.id);
    await expect(submit(offer.id, { ...guest, privacy: false })).rejects.toMatchObject({
      message: "invalid_guest",
    });
    const results = await Promise.all([submit(offer.id), submit(offer.id)]);
    expect(results[0]?.receipt).toBe(results[1]?.receipt);
    expect(results.map(({ replayed }) => replayed).sort()).toEqual([false, true]);
    await expect(submit(offer.id, { ...guest, marketing: true })).rejects.toMatchObject({
      message: "idempotency_key_reused",
    });
    const { rows } = await db.query(
      `
      select r.id, r.source, r.status, r.hold_expires_at, s.total_minor::text, s.accepted_by,
        c.marketing_opt_in, c.privacy_notice, c.country, c.email_queued
      from private.direct_booking_consents c
      join public.reservations r on r.id=c.reservation_id
      join public.stay_price_snapshots s on s.reservation_id=r.id where c.form_id=$1
    `,
      [offer.id],
    );
    expect(rows).toMatchObject([
      {
        source: "direct_web",
        status: "pending",
        hold_expires_at: null,
        total_minor: "4500000",
        accepted_by: null,
        privacy_notice: bookingPolicies.es.privacy,
        marketing_opt_in: false,
        country: guest.country,
        email_queued: false,
      },
    ]);
    const alert = await reception.client.rpc("list_recent_direct_bookings", {
      p_property_id: VOLCAN,
    });
    expect(alert.data).toMatchObject([{ id: rows[0].id, pending: true, email_queued: false }]);
    expect(
      (
        await reception.client.rpc("confirm_direct_booking", {
          p_property_id: VOLCAN,
          p_reservation_id: rows[0].id,
          p_revision: 1,
        })
      ).error,
    ).toBeNull();
    const receipt = results[0]!.receipt;
    expect(
      await runtimeCall("select private.direct_booking_receipt($1,$2) as value", [slug, receipt]),
    ).toMatchObject({ status: "confirmed" });
    expect(
      await runtimeCall("select private.direct_booking_receipt($1,$2) as value", [
        "demo-lago",
        receipt,
      ]),
    ).toBeNull();
  });

  it("commits the last unit once and enqueues a single compatible email job", async () => {
    const [first, second] = await Promise.all([search(2), search(2)]);
    await pastFillTime(first.id, second.id);
    const results = await Promise.allSettled([
      submit(first.id, { ...guest, marketing: true }, true),
      submit(second.id, { ...guest, marketing: true }, true),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.find((result) => result.status === "rejected")).toMatchObject({
      reason: { message: "inventory_unavailable" },
    });
    expect((await search(2)).options).toEqual([]);
    const { rows } = await db.query(
      `
      select j.normalized, m.automated_kind, c.marketing_opt_in, c.email_queued
      from public.channel_jobs j join public.messages m on m.channel_job_id=j.id
      join private.direct_booking_consents c on c.reservation_id::text=j.causation_id
      where c.form_id=any($1)
    `,
      [[first.id, second.id]],
    );
    expect(rows).toMatchObject([
      { automated_kind: "direct_booking_confirmation", marketing_opt_in: true, email_queued: true },
    ]);
    expect(emailJobSchema.parse(rows[0].normalized)).toMatchObject({
      to: guest.email,
      mode: "local",
    });
  });

  it("refuses a changed rate and a new restriction without consuming the room", async () => {
    const original = await search(4);
    await pastFillTime(original.id);
    await db.query(
      "update public.rate_nights set amount_minor=4600000 where rate_plan_id=$1 and night=$2",
      [bookingPlan, bookingDate(4)],
    );
    await expect(submit(original.id)).rejects.toMatchObject({ message: "price_changed" });
    const updated = await search(4);
    expect(updated.options[0]?.quote.total_minor).toBe("4600000");
    await pastFillTime(updated.id);
    await db.query(
      "update public.rate_nights set stop_sell=true where rate_plan_id=$1 and night=$2",
      [bookingPlan, bookingDate(4)],
    );
    await expect(submit(updated.id)).rejects.toMatchObject({ detail: "price_unavailable" });
    expect((await search(4)).options).toEqual([]);
  });

  it("refuses changes to the nightly breakdown even when the stay total is unchanged", async () => {
    const offer = await runtimeCall<{ id: string }>(
      "select private.direct_booking_search($1,$2,$3,2,0,1) as value",
      [slug, bookingDate(17), bookingDate(19)],
    );
    await pastFillTime(offer.id);
    await db.query(
      "update public.rate_nights set amount_minor=4500000+case when night=$2 then 100 else -100 end where rate_plan_id=$1 and night between $2 and $3",
      [bookingPlan, bookingDate(17), bookingDate(18)],
    );
    await expect(submit(offer.id)).rejects.toMatchObject({ message: "price_changed" });
  });

  it("enforces per-IP and per-property limits and closes old offers when disabled", async () => {
    const limit = (ip: string) =>
      runtimeCall<boolean>("select private.direct_booking_limit($1,'submit',$2) as value", [
        slug,
        ip,
      ]);
    const subnet = await Promise.all(
      Array.from({ length: 7 }, (_, i) => limit(`2001:db8::${i + 1}`)),
    );
    expect(subnet.filter(Boolean)).toHaveLength(6);
    expect(await limit("192.0.2.1")).toBe(true);
    const shared = await Promise.all(
      Array.from({ length: 53 }, (_, i) => limit(`198.51.100.${i + 1}`)),
    );
    expect(shared.filter(Boolean)).toHaveLength(52);
    const offer = await search(7);
    expect(
      (await owner.client.rpc("save_direct_booking_settings", ownerSettings(1, false))).error,
    ).toBeNull();
    expect(await publicPage()).toBeNull();
    expect(await submit(offer.id)).toBeNull();
    expect(
      (await owner.client.rpc("save_direct_booking_settings", ownerSettings(2, true, "confirmed")))
        .error,
    ).toBeNull();
    await expect(submit(offer.id)).rejects.toMatchObject({ message: "offer_expired" });
  });

  it("closes the page and refuses activation in Cloudbeds companion mode", async () => {
    const {
      rows: [source],
    } = await db.query("select mode,revision from public.inventory_sources where property_id=$1", [
      VOLCAN,
    ]);
    const cloudbeds = await owner.client.rpc("set_inventory_source", {
      p_property_id: VOLCAN,
      p_mode: "cloudbeds",
      p_expected_revision: source?.revision ?? 0,
      p_reason: "Escenario ficticio",
      p_reconciled: true,
    });
    expect(cloudbeds.error).toBeNull();
    try {
      expect(await publicPage()).toBeNull();
      expect(await search(7)).toBeNull();
      expect(
        (await owner.client.rpc("save_direct_booking_settings", ownerSettings(3, true))).error
          ?.message,
      ).toBe("activation_requirements");
    } finally {
      if (source) {
        await db.query(
          "update public.inventory_sources set mode=$2, revision=$3 where property_id=$1",
          [VOLCAN, source.mode, source.revision],
        );
      } else {
        await db.query("delete from public.inventory_sources where property_id=$1", [VOLCAN]);
      }
    }
  });
});
