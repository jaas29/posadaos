// Shared real-DB support for the P14/P15 OTA tests: fictional data, this slot's local database
// and the provider fake servers only. Nothing contacts Booking.com or Expedia.
import pg from "pg";
import type { LocalDate } from "@/contracts/dates";
import { addDays, localToday } from "@/contracts/dates";
import {
  DEFAULT_RETRY_POLICY,
  createChannelService,
  createPostgresChannelRepository,
  type ChannelJobRepository,
} from "@/modules/channels";
import {
  createOtaConnector,
  createOtaInboundHandlers,
  createOtaSync,
  readOtaRuntime,
  type OtaConnector,
  type OtaProvider,
} from "@/modules/channels/ota";
import { createChannelWorker } from "@/workers/channel-worker";
import { workerWiring } from "@/workers/wiring";
import { TYPES, VOLCAN, assertLocal, newKey, signedIn, USERS } from "./helpers";

export const ACCOUNTS: Record<OtaProvider, string> = {
  booking: "demo-volcan-booking",
  expedia: "demo-volcan-expedia",
};
export const RATE_PLAN = "60000000-0000-4000-8000-0000000000a1";
export const WINDOW_DAYS = 21;

export function otaPool() {
  const url = process.env.POSADA_LOCAL_DB_URL;
  if (!url) throw new Error("POSADA_LOCAL_DB_URL no está definido; ejecute `pnpm db:start`.");
  assertLocal(url);
  return new pg.Pool({ connectionString: url, max: 8 });
}

export async function owner() {
  return signedIn(USERS.owner);
}

/** Clean fictional state for one OTA test (reservations, OTA tables, OTA jobs/messages). */
export async function resetOta(pool: pg.Pool) {
  await pool.query(`truncate public.reservation_requests, public.inventory_blocks, public.financial_entries,
    public.folios, public.room_assignments, public.stay_items, public.reservations, public.guests,
    public.inventory_nights, public.ota_reservation_events, public.ota_reservation_conflicts,
    public.ota_ari_state, public.ota_product_mappings restart identity cascade`);
  await pool.query(`delete from public.channel_job_events where job_id in
    (select id from public.channel_jobs where provider in ('booking', 'expedia'))`);
  await pool.query(`update public.messages set channel_job_id = null where channel_job_id in
    (select id from public.channel_jobs where provider in ('booking', 'expedia'))`);
  await pool.query(`delete from public.channel_jobs where provider in ('booking', 'expedia')`);
  await pool.query(`delete from public.channel_revision_watermarks where scope_key like 'scope:v1:booking:%'
    or scope_key like 'scope:v1:expedia:%'`);
  await pool.query(`delete from public.rate_nights where rate_plan_id = $1`, [RATE_PLAN]);
  await pool.query(
    `insert into public.rate_plans (id, property_id, code, name, currency, charges_status, stay_length_basis)
     values ($1, $2, 'OTA', 'Tarifa OTA (ficticia)', 'USD', 'configured', 'arrival_night')
     on conflict (id) do update set revision = public.rate_plans.revision, active = true`,
    [RATE_PLAN, VOLCAN],
  );
  await pool.query(
    `update public.channel_accounts set enabled = true where property_id = $1 and channel in ('booking', 'expedia')`,
    [VOLCAN],
  );
  await pool.query(
    `update public.ota_channel_settings set ari_window_days = $2, last_pull_at = null, last_pull_ok_at = null,
       last_pull_code = null where property_id = $1`,
    [VOLCAN, WINDOW_DAYS],
  );
}

export async function mapStandard(provider: OtaProvider, room = "STD-EXT", rate = "BAR-EXT") {
  const { client } = await owner();
  const { error } = await client.rpc("ota_mapping_set", {
    p_property_id: VOLCAN,
    p_provider: provider,
    p_room_type_id: TYPES.standard,
    p_rate_plan_id: RATE_PLAN,
    p_external_room_id: room,
    p_external_rate_id: rate,
    p_reason: "Mapeo ficticio de prueba",
  });
  if (error) throw new Error(`ota_mapping_set: ${error.message}`);
}

export function today(): LocalDate {
  return localToday("America/Costa_Rica");
}

export function night(offset: number): LocalDate {
  return addDays(today(), offset);
}

/** Changes the nightly amount through the P05 public operation (owner, audited). */
export async function changeRate(from: LocalDate, to: LocalDate, amountMinor: string) {
  const { client } = await owner();
  const { data: plan } = await client
    .from("rate_plans")
    .select("revision")
    .eq("id", RATE_PLAN)
    .single();
  const { error } = await client.rpc("change_rates", {
    p_property_id: VOLCAN,
    p_rate_plan_id: RATE_PLAN,
    p_room_type_id: TYPES.standard,
    p_from: from,
    p_to: to,
    p_weekdays: [0, 1, 2, 3, 4, 5, 6],
    p_expected_revision: (plan as { revision: number }).revision,
    p_idempotency_key: newKey("rate"),
    p_reason: "Cambio de tarifa ficticio",
    p_patch: { amount_minor: amountMinor },
  });
  if (error) throw new Error(`change_rates: ${error.message} ${error.details}`);
}

export interface Harness {
  repo: ChannelJobRepository;
  runWorker(maxRounds?: number): Promise<void>;
  sync(): ReturnType<ReturnType<typeof createOtaSync>["runOnce"]>;
  connector: OtaConnector | null;
}

/** Worker + sync wired exactly like src/workers/main.ts, with a fast retry policy. */
export function harness(
  pool: pg.Pool,
  provider: OtaProvider,
  endpoint: { url: string; token: string } | null,
): Harness {
  const env = endpoint
    ? {
        POSADA_ENV_MODE: "local",
        [`POSADA_${provider.toUpperCase()}_MODE`]: "fake",
        [`POSADA_${provider.toUpperCase()}_ENDPOINT`]: endpoint.url,
        [`POSADA_${provider.toUpperCase()}_FAKE_TOKEN`]: endpoint.token,
      }
    : {};
  const connector = createOtaConnector(readOtaRuntime(provider, env));
  const repo = createPostgresChannelRepository(pool);
  const wiring = workerWiring({
    email: { state: "unconfigured", reason: "not_set", message: "sin correo" },
    sql: pool,
    otaConnectors: connector ? [connector] : [],
  });
  const worker = createChannelWorker({
    workerId: `ota-test-${provider}`,
    repository: repo,
    providers: wiring.providers,
    inboundHandlers: { ...wiring.inboundHandlers, ...createOtaInboundHandlers(pool) },
    policy: { ...DEFAULT_RETRY_POLICY, baseDelayMs: 40, maxDelayMs: 80 },
    leaseMs: 8_000,
    random: () => 0,
  });
  const sync = createOtaSync({
    sql: pool,
    channels: createChannelService({ repository: repo }),
    connectors: connector ? { [provider]: connector } : {},
  });
  return {
    repo,
    connector,
    sync: () => sync.runOnce(VOLCAN),
    async runWorker(maxRounds = 30) {
      for (let i = 0; i < maxRounds; i += 1) {
        const summary = await worker.runOnce();
        if (summary.status !== "ok") throw new Error(`worker: ${summary.code}`);
        if (summary.claimed === 0) {
          const { rows } = await pool.query(
            `select count(*)::int n from public.channel_jobs where provider = $1 and state = 'pending'`,
            [provider],
          );
          if ((rows[0] as { n: number }).n === 0) return;
          await new Promise((r) => setTimeout(r, 60));
        }
      }
    },
  };
}

export async function jobs(pool: pg.Pool, provider: OtaProvider, kind?: string) {
  const { rows } = await pool.query(
    `select id, kind, state, park_reason, attempts, source_revision, last_error_code, external_ref, normalized
     from public.channel_jobs where provider = $1 and ($2::text is null or kind = $2) order by created_at, id`,
    [provider, kind ?? null],
  );
  return rows as {
    id: string;
    kind: string;
    state: string;
    park_reason: string | null;
    attempts: number;
    source_revision: string | null;
    last_error_code: string | null;
    external_ref: string | null;
    normalized: Record<string, unknown>;
  }[];
}

export async function reservationByExternal(pool: pg.Pool, provider: OtaProvider, ext: string) {
  const { rows } = await pool.query(
    `select r.id, r.code, r.status, r.source, r.source_reference, r.revision, l.external_version,
       (select json_agg(json_build_object('type', s.room_type_id, 'arrival', to_char(s.arrival, 'YYYY-MM-DD'),
          'departure', to_char(s.departure, 'YYYY-MM-DD'), 'adults', s.adults) order by s.arrival)
        from public.stay_items s where s.reservation_id = r.id and s.removed_at is null) as items
     from public.ota_reservation_links l join public.reservations r on r.id = l.reservation_id
     where l.provider = $1 and l.external_reservation_id = $2`,
    [provider, ext],
  );
  return rows[0] as
    | {
        id: string;
        code: string;
        status: string;
        source: string;
        source_reference: string;
        revision: number;
        external_version: string;
        items: { type: string; arrival: string; departure: string; adults: number }[];
      }
    | undefined;
}

export async function countWhere(pool: pg.Pool, sql: string, params: unknown[] = []) {
  const { rows } = await pool.query(`select count(*)::int as n from ${sql}`, params);
  return (rows[0] as { n: number }).n;
}

/** Fills every standard room for the given nights with direct (non-OTA) reservations. */
export async function fillStandard(arrival: LocalDate, departure: LocalDate) {
  const { service } = await owner();
  const ids: string[] = [];
  for (let i = 0; i < 3; i += 1) {
    const r = await service.createReservation({
      idempotencyKey: newKey("fill"),
      source: "direct",
      guest: { fullName: `Huésped Directo ${i} (ficticio)` },
      items: [{ roomTypeId: TYPES.standard, arrival, departure, adults: 2, children: 0 }],
    });
    if (r.status !== "ok") throw new Error(`createReservation: ${r.status}`);
    ids.push(r.data.reservationId);
  }
  return ids;
}
