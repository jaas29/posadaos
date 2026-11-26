import { createClient } from "@supabase/supabase-js";
import pg from "pg";
import type { Actor } from "@/contracts/access";
import { addDays, eachNight, localToday, type LocalDate } from "@/contracts/dates";
import { getActor } from "@/modules/access";
import { createReservationService } from "@/modules/reservations";
import type { AppSupabaseClient, Database } from "@/platform/supabase/types";

export const PASSWORD = "Demo-Posada-2026";
export const USERS = {
  owner: "propietaria@demo-volcan.test",
  reception: "recepcion@demo-volcan.test",
  otherReception: "recepcion@demo-lago.test",
} as const;
export const VOLCAN = "10000000-0000-4000-8000-000000000001";
export const LAGO = "10000000-0000-4000-8000-000000000002";
export const TYPES = {
  standard: "20000000-0000-4000-8000-000000000001",
  family: "20000000-0000-4000-8000-000000000002",
  suite: "20000000-0000-4000-8000-000000000003",
} as const;
export const ROOMS = {
  std101: "30000000-0000-4000-8000-000000000001",
  family1: "30000000-0000-4000-8000-000000000004",
} as const;

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} no está definido; ejecute \`pnpm db:start\` primero.`);
  return value;
}

export function assertLocal(url: string) {
  const host = new URL(url).hostname;
  if (!["127.0.0.1", "localhost", "::1"].includes(host)) {
    throw new Error(`Las pruebas de integración solo corren contra una base local (${host}).`);
  }
}

export function anonClient(): AppSupabaseClient {
  const url = requireEnv("NEXT_PUBLIC_SUPABASE_URL");
  assertLocal(url);
  return createClient<Database>(url, requireEnv("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

export async function signedIn(email: string) {
  const client = anonClient();
  const { error } = await client.auth.signInWithPassword({ email, password: PASSWORD });
  if (error) throw new Error(`No se pudo iniciar sesión como ${email}: ${error.message}`);
  const actor = await getActor(client);
  if (actor.status !== "ok") throw new Error(`Sin actor para ${email}: ${actor.message}`);
  return { client, actor: actor.data, service: createReservationService(client, actor.data) };
}

/** Direct superuser connection to the local disposable database (assertions/cleanup only). */
export function adminDb() {
  const url = requireEnv("POSADA_LOCAL_DB_URL");
  assertLocal(url);
  return new pg.Pool({ connectionString: url, max: 2 });
}

export async function clearReservations(db: pg.Pool) {
  await db.query(`truncate public.reservation_requests, public.inventory_blocks, public.financial_entries, public.folios, public.room_assignments,
    public.stay_items, public.reservations, public.guests, public.inventory_nights,
    public.audit_events restart identity cascade`);
}

/** Far-future property-local dates so the arrival-in-past rule never interferes. */
export function futureNight(actor: Actor, offset: number): LocalDate {
  return addDays(localToday(actor.property.timezone), 400 + offset);
}

let keyCounter = 0;
export function newKey(label: string) {
  keyCounter += 1;
  return `test-${label}-${keyCounter}-${crypto.randomUUID()}`;
}

export function stay(
  roomTypeId: string,
  arrival: LocalDate,
  departure: LocalDate,
  extra: { adults?: number; children?: number; roomId?: string } = {},
) {
  return {
    roomTypeId,
    arrival,
    departure,
    adults: extra.adults ?? 2,
    children: extra.children ?? 0,
    roomId: extra.roomId,
  };
}

export async function committed(db: pg.Pool, roomTypeId: string, from: LocalDate, to: LocalDate) {
  const { rows } = await db.query<{ night: string; committed: number }>(
    `select to_char(night, 'YYYY-MM-DD') as night, committed from public.inventory_nights
     where room_type_id = $1 and night >= $2 and night < $3 order by night`,
    [roomTypeId, from, to],
  );
  // A night without an inventory row has nothing committed (rows are created lazily
  // and disappear with a rolled-back transaction).
  const byNight = new Map(rows.map((r) => [r.night, r.committed]));
  return Object.fromEntries(eachNight(from, to).map((night) => [night, byNight.get(night) ?? 0]));
}

export async function count(db: pg.Pool, table: string) {
  const { rows } = await db.query<{ n: string }>(`select count(*) as n from public.${table}`);
  return Number(rows[0]!.n);
}
