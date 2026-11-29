import { addDays, localToday } from "../../src/contracts/dates";
import { TYPES, VOLCAN, adminDb } from "../integration/helpers";

export const bookingSlug = "demo-volcan";
export const bookingType = TYPES.suite; // One physical room, to exercise last-room races.
export const bookingPlan = "e4000000-0000-4000-8000-000000000013";
export const bookingDate = (offset = 0) => addDays(localToday("America/Costa_Rica"), 174 + offset);
export const bookingPolicies = {
  es: {
    cancellation: "Cancelación de prueba.",
    checkin: "Entrada desde las 14:00.",
    deposit: "Pago al llegar.",
    privacy: "Aviso de privacidad de prueba.",
  },
  en: {
    cancellation: "Test cancellation policy.",
    checkin: "Check in from 2 p.m.",
    deposit: "Pay on arrival.",
    privacy: "Test privacy notice.",
  },
};
export const bookingRooms = {
  [bookingType]: { sell: true, es: "Suite de prueba.", en: "Test suite.", photo: "" },
};

export async function prepareDirectBooking(db: ReturnType<typeof adminDb>) {
  await db.query("update public.properties set default_currency='CRC' where id=$1", [VOLCAN]);
  await db.query(
    `
    insert into public.rate_plans(id,property_id,code,name,currency,charges_status,stay_length_basis)
    values($1,$2,'W13-TEST','Plan web (prueba)','CRC','configured','arrival_night')
  `,
    [bookingPlan, VOLCAN],
  );
  await db.query(
    `
    insert into public.rate_nights(rate_plan_id,property_id,room_type_id,night,amount_minor,revision)
    select $1,$2,$3,$4::date+i,4500000,1 from generate_series(0,20) i
  `,
    [bookingPlan, VOLCAN, bookingType, bookingDate()],
  );
}

export async function clearDirectBooking(db: ReturnType<typeof adminDb>) {
  const connection = await db.connect();
  try {
    await connection.query("begin");
    const { rows } = await connection.query<{
      id: string;
      primary_guest_id: string;
      idempotency_key: string;
    }>(
      "select id, primary_guest_id, idempotency_key from public.reservations where property_id=$1 and source='direct_web'",
      [VOLCAN],
    );
    const ids = rows.map(({ id }) => id);
    await connection.query(
      "delete from public.messages where thread_id in (select id from public.message_threads where reservation_id=any($1::uuid[]))",
      [ids],
    );
    await connection.query(
      "delete from public.message_threads where reservation_id=any($1::uuid[])",
      [ids],
    );
    const webJobs =
      "select id from public.channel_jobs where property_id=$1 and causation_id=any($2::text[])";
    await connection.query(`delete from public.channel_job_events where job_id in (${webJobs})`, [
      VOLCAN,
      ids,
    ]);
    await connection.query(`delete from public.channel_jobs where id in (${webJobs})`, [
      VOLCAN,
      ids,
    ]);
    await connection.query(
      "delete from private.direct_booking_consents where reservation_id=any($1::uuid[])",
      [ids],
    );
    await connection.query(
      "alter table public.stay_price_snapshots disable trigger stay_price_snapshots_immutable",
    );
    await connection.query(
      "delete from public.stay_price_snapshots where reservation_id=any($1::uuid[])",
      [ids],
    );
    await connection.query(
      "alter table public.stay_price_snapshots enable trigger stay_price_snapshots_immutable",
    );
    await connection.query(
      "delete from public.room_assignments where stay_item_id in (select id from public.stay_items where reservation_id=any($1::uuid[]))",
      [ids],
    );
    await connection.query("delete from public.stay_items where reservation_id=any($1::uuid[])", [
      ids,
    ]);
    await connection.query("delete from public.folios where reservation_id=any($1::uuid[])", [ids]);
    await connection.query(
      "delete from public.reservation_guests where reservation_id=any($1::uuid[])",
      [ids],
    );
    await connection.query("delete from public.reservations where id=any($1::uuid[])", [ids]);
    await connection.query("delete from public.guests where id=any($1::uuid[])", [
      rows.map((row) => row.primary_guest_id),
    ]);
    await connection.query(
      "delete from public.reservation_requests where property_id=$1 and idempotency_key=any($2::text[])",
      [VOLCAN, rows.map((row) => row.idempotency_key)],
    );
    await connection.query("select private.reconcile_inventory($1)", [VOLCAN]);
    await connection.query("delete from private.direct_booking_settings where property_id=$1", [
      VOLCAN,
    ]);
    await connection.query("delete from private.direct_booking_offers where property_id=$1", [
      VOLCAN,
    ]);
    await connection.query("delete from private.direct_booking_limits where property_id=$1", [
      VOLCAN,
    ]);
    await connection.query("delete from public.rate_nights where rate_plan_id=$1", [bookingPlan]);
    await connection.query("delete from public.rate_plans where id=$1", [bookingPlan]);
    await connection.query("update public.properties set default_currency='USD' where id=$1", [
      VOLCAN,
    ]);
    await connection.query("commit");
  } catch (error) {
    await connection.query("rollback");
    throw error;
  } finally {
    connection.release();
  }
}
