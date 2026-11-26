// Cloudbeds companion mode: a manual, read-only copy of reservations. Cloudbeds stays the system
// of record. Nothing here writes to Cloudbeds or to PosadaOS reservations, inventory or folios.
import { z } from "zod";
import type { OperationResult } from "@/contracts/result";
import { isDemoMode } from "@/platform/demo-mode";
import { decimalToMinor } from "@/modules/rates/money-format";
import { readFailure, readInventorySource } from "./source";
export * from "./source";
import type { Actor } from "@/contracts/access";
import type { LocalDate } from "@/contracts/dates";
import { addDays, isLocalDate, localToday } from "@/contracts/dates";
import type { CalendarEntry, CalendarRoomType, ReservationStatus } from "@/contracts/reservations";
import { authorize } from "@/modules/access";
import { isLocalDbUrl } from "@/platform/local-db";
import type { Json } from "@/platform/supabase/database.types";
import type { AppSupabaseClient } from "@/platform/supabase/types";
import {
  CLOUDBEDS_LIVE_BASE_URL,
  CloudbedsError,
  fetchReservations,
  type CloudbedsErrorCode,
  type CloudbedsReservation,
} from "./client";

export { CloudbedsError, fetchReservations } from "./client";

type Env = Record<string, string | undefined>;

export type CloudbedsConfig =
  | { state: "off" }
  | { state: "misconfigured"; message: string }
  | {
      state: "ready";
      mode: "fake" | "live";
      baseUrl: string;
      apiKey: string;
      propertyId: string | null;
      sourceCurrency: string | null;
    };

/** Explicit on purpose: having a key is never enough to contact the real Cloudbeds. */
export function readCloudbedsConfig(env: Env = process.env): CloudbedsConfig {
  const mode = (env.POSADA_CLOUDBEDS_MODE ?? "off").trim().toLowerCase();
  if (mode === "off") return { state: "off" };
  if (env.POSADA_ENV_MODE && !["local", "test", "staging", "live"].includes(env.POSADA_ENV_MODE))
    return { state: "misconfigured", message: "El entorno de Cloudbeds no es válido." };
  const apiKey = env.POSADA_CLOUDBEDS_API_KEY?.trim();
  if (!apiKey) return { state: "misconfigured", message: "Falta POSADA_CLOUDBEDS_API_KEY." };
  const propertyId = env.POSADA_CLOUDBEDS_PROPERTY_ID?.trim() ?? null;
  const sourceCurrency = env.POSADA_CLOUDBEDS_SOURCE_CURRENCY?.trim() ?? null;
  if (sourceCurrency && !Intl.supportedValuesOf("currency").includes(sourceCurrency))
    return { state: "misconfigured", message: "La moneda verificada de Cloudbeds no es válida." };
  if (mode === "live") {
    if (
      isDemoMode(env) ||
      !["staging", "live"].includes(env.POSADA_ENV_MODE ?? "") ||
      !z.uuid().safeParse(propertyId).success ||
      env.POSADA_CLOUDBEDS_MODIFIED_TIMEZONE !== "UTC"
    )
      return {
        state: "misconfigured",
        message:
          "Cloudbeds en vivo requiere un entorno staging/live, una propiedad vinculada y confirmar dateModified en UTC; está prohibido en demo.",
      };
    return {
      state: "ready",
      mode: "live",
      baseUrl: CLOUDBEDS_LIVE_BASE_URL,
      apiKey,
      propertyId,
      sourceCurrency,
    };
  }
  if (mode === "fake") {
    const baseUrl = env.POSADA_CLOUDBEDS_BASE_URL?.trim();
    if (!baseUrl || !isLocalDbUrl(baseUrl)) {
      return {
        state: "misconfigured",
        message: "El modo de prueba necesita POSADA_CLOUDBEDS_BASE_URL en esta computadora.",
      };
    }
    return { state: "ready", mode: "fake", baseUrl, apiKey, propertyId, sourceCurrency };
  }
  return { state: "misconfigured", message: "POSADA_CLOUDBEDS_MODE no es válido." };
}

export interface MirrorRow {
  cloudbeds_id: string;
  sub_reservation_id: string;
  guest_name: string;
  status: CloudbedsReservation["status"];
  arrival: string;
  departure: string;
  adults: number;
  children: number;
  room_type_name: string | null;
  room_name: string | null;
  room_canceled: boolean;
  source_name: string | null;
  balance_minor: string | null;
  balance_currency: string | null;
  balance_source: string | null;
  source_currency: string | null;
  date_modified: string;
}

const dateOnly = (value: string) => value.slice(0, 10);
/**
 * The reference does not state the zone of dateModified. Read as UTC so results do not depend on
 * the server's clock zone; an invalid value throws and fails the whole sync. To verify on a real account.
 */
function toInstant(value: string): string {
  const text = value.trim().replace(" ", "T");
  return new Date(/(?:Z|[+-]\d{2}:?\d{2})$/.test(text) ? text : `${text}Z`).toISOString();
}

/** Reservation-level balance evidence is repeated per room and deduplicated by source ID on read. */
export function toMirrorRows(
  reservation: CloudbedsReservation,
  verifiedCurrency: string | null = null,
): MirrorRow[] {
  const base = {
    cloudbeds_id: reservation.reservationID,
    guest_name: reservation.guestName?.trim() || "Sin nombre",
    status: reservation.status,
    source_name: reservation.sourceName ?? null,
    date_modified: toInstant(reservation.dateModified),
  };
  const currency =
    verifiedCurrency &&
    Intl.supportedValuesOf("currency").includes(verifiedCurrency) &&
    (!reservation.currency || reservation.currency === verifiedCurrency)
      ? verifiedCurrency
      : null;
  const raw =
    reservation.balance == null ||
    (typeof reservation.balance === "number" && !Number.isSafeInteger(reservation.balance))
      ? null
      : String(reservation.balance);
  // Decimal strings and BigInt only. Negative source balances are evidence, never refunds.
  const negative = raw?.startsWith("-") ?? false;
  const exact =
    raw !== null && currency ? decimalToMinor(negative ? raw.slice(1) : raw, currency) : null;
  const balance = exact === null ? null : `${negative && exact !== "0" ? "-" : ""}${exact}`;
  const rooms = reservation.rooms?.length ? reservation.rooms : [null];
  return rooms.map((room, index) => ({
    ...base,
    sub_reservation_id: room?.subReservationID ?? (rooms.length > 1 ? String(index) : ""),
    arrival: dateOnly(room?.roomCheckIn ?? reservation.startDate),
    departure: dateOnly(room?.roomCheckOut ?? reservation.endDate),
    adults: room?.adults ?? reservation.adults ?? 0,
    children: room?.children ?? reservation.children ?? 0,
    room_type_name: room?.roomTypeName ?? null,
    room_name: room?.roomName ?? null,
    room_canceled: room?.roomStatus === "cancelled",
    balance_minor: balance,
    balance_currency: balance === null ? null : currency,
    balance_source: raw,
    source_currency: reservation.currency ?? null,
  }));
}

export const SYNC_ERROR_MESSAGES: Record<CloudbedsErrorCode | "not_configured", string> = {
  environment_blocked: "El entorno no permite consultar Cloudbeds en vivo.",
  rate_limited:
    "Cloudbeds pidió bajar el ritmo. La sincronización se detuvo; espere antes de intentar de nuevo.",
  rejected_key: "Cloudbeds rechazó la clave de API. Revísela o créela de nuevo.",
  provider_error: "Cloudbeds devolvió un error. La sincronización se detuvo y no cambió nada.",
  bad_response: "La respuesta de Cloudbeds no tiene el formato esperado. No se cambió nada.",
  network: "No se pudo conectar con Cloudbeds. Revise la conexión; no se cambió nada.",
  too_many_pages: "Hay demasiados cambios para una sola sincronización. No se cambió nada.",
  not_configured: "La conexión con Cloudbeds no está configurada en este servidor.",
};

/** Re-read a little before the last sync: a change made during it must not be missed. */
const CURSOR_OVERLAP_MS = 5 * 60_000;

export type SyncResult =
  | { status: "ok"; data: { reservations: number; requests: number } }
  | { status: "failed"; code: string; message: string };

export interface SyncStatus {
  finishedAt: string | null;
  ok: boolean;
  reservations: number;
  requests: number;
  errorMessage: string | null;
}

const runSchema = z.object({
  status: z.enum(["ok", "failed"]),
  requests: z.number(),
  reservations: z.number(),
  cursor_at: z.string().nullable(),
  error_code: z.string().nullable(),
  finished_at: z.string(),
});

const mirrorSchema = z.object({
  cloudbeds_id: z.string(),
  sub_reservation_id: z.string(),
  guest_name: z.string(),
  status: z.enum([
    "not_confirmed",
    "confirmed",
    "canceled",
    "checked_in",
    "checked_out",
    "no_show",
  ]),
  arrival: z.string(),
  departure: z.string(),
  adults: z.number(),
  children: z.number(),
  room_type_name: z.string().nullable(),
  room_name: z.string().nullable(),
  room_canceled: z.boolean(),
  source_name: z.string().nullable(),
  balance_minor: z
    .string()
    .regex(/^-?\d+$/)
    .nullable(),
  balance_currency: z.string().nullable(),
  balance_source: z.string().nullable().optional(),
  source_currency: z.string().nullable().optional(),
  date_modified: z.string(),
  synced_at: z.string().optional(),
});
export type StoredMirrorRow = z.infer<typeof mirrorSchema>;

const STATUS_MAP: Partial<Record<MirrorRow["status"], ReservationStatus>> = {
  not_confirmed: "pending",
  confirmed: "confirmed",
  checked_in: "in_house",
  checked_out: "checked_out",
};

const normalize = (text: string) => text.trim().toLowerCase().replace(/\s+/g, " ");

/**
 * Cloudbeds rows as calendar entries. A room matches by code or name; without a match it still
 * shows, under the name Cloudbeds uses. Cancelled and no-show stays never appear.
 */
export function mirrorToEntries(
  rows: StoredMirrorRow[],
  roomTypes: CalendarRoomType[],
): CalendarEntry[] {
  const rooms = new Map<string, { id: string; typeId: string } | null>();
  for (const type of roomTypes) {
    for (const room of type.rooms) {
      for (const alias of [room.code, room.name]) {
        const key = normalize(alias);
        const previous = rooms.get(key);
        rooms.set(
          key,
          rooms.has(key) && previous?.id !== room.id ? null : { id: room.id, typeId: type.id },
        );
      }
    }
  }
  return rows.flatMap((row) => {
    const status = STATUS_MAP[row.status];
    if (!status || row.room_canceled) return [];
    const room = row.room_name ? rooms.get(normalize(row.room_name)) : undefined;
    const typeByName = roomTypes.find(
      (t) => row.room_type_name && normalize(t.name) === normalize(row.room_type_name),
    );
    return [
      {
        stayItemId: `cloudbeds:${row.cloudbeds_id}:${row.sub_reservation_id}`,
        reservationId: row.cloudbeds_id,
        code: row.cloudbeds_id,
        status,
        guestName: row.guest_name,
        roomTypeId: room?.typeId ?? typeByName?.id ?? "",
        roomId: room?.id ?? null,
        arrival: row.arrival as LocalDate,
        departure: row.departure as LocalDate,
        stayArrival: row.arrival as LocalDate,
        stayDeparture: row.departure as LocalDate,
        adults: row.adults,
        children: row.children,
        externalSource: "cloudbeds" as const,
        externalRoomLabel: row.room_name ?? row.room_type_name ?? undefined,
      },
    ];
  });
}

export function createCloudbedsService(
  client: AppSupabaseClient,
  actor: Actor,
  env: Env = process.env,
) {
  const propertyId = actor.property.id;
  const config = readCloudbedsConfig(env);

  async function latestRuns() {
    const { data, error } = await client
      .from("cloudbeds_sync_runs")
      .select("status, requests, reservations, cursor_at, error_code, finished_at")
      .eq("property_id", propertyId)
      .order("finished_at", { ascending: false })
      .limit(50);
    if (error) return null;
    const parsed = z.array(runSchema).safeParse(data);
    return parsed.success ? parsed.data : null;
  }

  async function getSyncStatus(): Promise<OperationResult<SyncStatus | null>> {
    const access = await readInventorySource(client, propertyId);
    if (access.status !== "ok") return access;
    const runs = await latestRuns();
    if (!runs) return readFailure("No se pudo leer el estado de la copia de Cloudbeds.");
    const latest = runs[0];
    if (!latest) return { status: "ok", data: null };
    return {
      status: "ok",
      data: {
        finishedAt: latest.finished_at,
        ok: latest.status === "ok",
        reservations: latest.reservations,
        requests: latest.requests,
        errorMessage:
          latest.status === "failed"
            ? (SYNC_ERROR_MESSAGES[latest.error_code as CloudbedsErrorCode] ??
              "La sincronización falló.")
            : null,
      },
    };
  }

  /** Rows touching [from, to], one reservation or the whole range. */
  async function listMirror(
    from: LocalDate,
    to: LocalDate,
  ): Promise<OperationResult<StoredMirrorRow[]>> {
    const access = await readInventorySource(client, propertyId);
    if (access.status !== "ok") return access;
    const { data, error } = await client
      .from("cloudbeds_reservations")
      .select(
        "cloudbeds_id, sub_reservation_id, guest_name, status, arrival, departure, adults, children, room_type_name, room_name, room_canceled, source_name, balance_minor::text, balance_currency, balance_source, source_currency, date_modified",
      )
      .eq("property_id", propertyId)
      .lte("arrival", to)
      .gte("departure", from);
    if (error)
      return readFailure("No se pudo leer la copia de Cloudbeds. Los datos están incompletos.");
    const parsed = z.array(mirrorSchema).safeParse(data);
    return parsed.success
      ? { status: "ok", data: parsed.data }
      : readFailure("La copia de Cloudbeds contiene datos inválidos.");
  }

  async function getMirrorReservation(id: string): Promise<OperationResult<StoredMirrorRow[]>> {
    const access = await readInventorySource(client, propertyId);
    if (access.status !== "ok") return access;
    const { data, error } = await client
      .from("cloudbeds_reservations")
      .select(
        "cloudbeds_id, sub_reservation_id, guest_name, status, arrival, departure, adults, children, room_type_name, room_name, room_canceled, source_name, balance_minor::text, balance_currency, balance_source, source_currency, date_modified, synced_at",
      )
      .eq("property_id", propertyId)
      .eq("cloudbeds_id", id);
    if (error)
      return readFailure("No se pudo leer la copia de Cloudbeds. Los datos están incompletos.");
    const parsed = z.array(mirrorSchema).safeParse(data);
    return parsed.success
      ? { status: "ok", data: parsed.data }
      : readFailure("La copia de Cloudbeds contiene datos inválidos.");
  }

  async function sync(
    options: {
      fetchImpl?: typeof fetch;
      sleep?: (ms: number) => Promise<void>;
    } = {},
  ): Promise<SyncResult> {
    if (!authorize(actor, "integrations.manage")) {
      return {
        status: "failed",
        code: "permission_denied",
        message: "Solo un propietario/a puede sincronizar con Cloudbeds.",
      };
    }
    if (config.state !== "ready") {
      return {
        status: "failed",
        code: "not_configured",
        message: SYNC_ERROR_MESSAGES.not_configured,
      };
    }
    if (config.propertyId && config.propertyId !== propertyId)
      return {
        status: "failed",
        code: "property_binding_mismatch",
        message: "La conexión Cloudbeds pertenece a otra propiedad.",
      };
    const token = crypto.randomUUID();
    const claim = await client.rpc("cloudbeds_claim_sync", {
      p_property_id: propertyId,
      p_token: token,
    });
    if (claim.error || claim.data !== true)
      return {
        status: "failed",
        code: "sync_unavailable",
        message:
          "Sincronización no disponible: confirme el modo Cloudbeds o espere a que termine la sincronización actual.",
      };
    try {
      const runs = await latestRuns();
      if (!runs)
        return { status: "failed", code: "unexpected", message: "No se pudo leer el historial." };
      const lastOk = runs.find((r) => r.status === "ok" && r.cursor_at);
      if (
        lastOk?.cursor_at &&
        (!Number.isFinite(Date.parse(lastOk.cursor_at)) ||
          Date.parse(lastOk.cursor_at) > Date.now() + 60_000)
      )
        return {
          status: "failed",
          code: "invalid_cursor",
          message:
            "El cursor de Cloudbeds no es válido; revise la zona horaria antes de sincronizar.",
        };
      const startedAt = new Date();
      const today = localToday(actor.property.timezone);

      try {
        const { reservations, requests } = await fetchReservations({
          baseUrl: config.baseUrl,
          apiKey: config.apiKey,
          env,
          modifiedFrom: lastOk?.cursor_at
            ? new Date(new Date(lastOk.cursor_at).getTime() - CURSOR_OVERLAP_MS)
            : null,
          checkOutFrom: addDays(today, -1),
          fetchImpl: options.fetchImpl,
          sleep: options.sleep,
        });
        const rows = reservations.flatMap((r) => toMirrorRows(r, config.sourceCurrency));
        if (rows.some((r) => new Date(r.date_modified).getTime() > Date.now() + 60_000))
          throw new CloudbedsError("bad_response", requests);
        if (rows.some((r) => !isLocalDate(r.arrival) || !isLocalDate(r.departure))) {
          throw new CloudbedsError("bad_response", requests);
        }
        const { error } = await client.rpc("cloudbeds_apply_sync", {
          p_property_id: propertyId,
          p_token: token,
          p_cursor: startedAt.toISOString(),
          p_requests: requests,
          p_rows: rows as unknown as Json,
        });
        if (error) {
          return {
            status: "failed",
            code: "unexpected",
            message: "No se pudo guardar la sincronización; no cambió nada.",
          };
        }
        return { status: "ok", data: { reservations: reservations.length, requests } };
      } catch (error) {
        const failure =
          error instanceof CloudbedsError ? error : new CloudbedsError("bad_response", 0);
        await client.rpc("cloudbeds_record_sync_failure", {
          p_property_id: propertyId,
          p_requests: failure.requests,
          p_error_code: failure.code,
        });
        return { status: "failed", code: failure.code, message: SYNC_ERROR_MESSAGES[failure.code] };
      }
    } finally {
      await client.rpc("cloudbeds_release_sync", { p_property_id: propertyId, p_token: token });
    }
  }

  return { config, getSyncStatus, listMirror, getMirrorReservation, sync };
}

export { mirrorBalances } from "./balances";
