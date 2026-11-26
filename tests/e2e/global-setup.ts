import pg from "pg";
import { assertLocal } from "../integration/helpers";

/** Starts each journey from a clean reservation state in the local disposable database. */
export default async function globalSetup() {
  const url = process.env.POSADA_LOCAL_DB_URL;
  if (!url) throw new Error("POSADA_LOCAL_DB_URL no está definido; ejecute `pnpm db:start`.");
  assertLocal(url);
  const db = new pg.Client({ connectionString: url });
  await db.connect();
  try {
    await db.query(`truncate public.financial_entries, public.folios, public.room_assignments,
      public.stay_items, public.reservations, public.guests, public.inventory_nights,
      public.audit_events restart identity cascade`);
  } finally {
    await db.end();
  }
}
