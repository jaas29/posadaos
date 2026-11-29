import type { AppSupabaseClient } from "@/platform/supabase/types";

export interface AiosellStatus {
  enabled: boolean;
  fixture: boolean;
  lastPush: string | null;
  lastReceive: string | null;
  lastPull: string | null;
  pullError: string | null;
  jobError: string | null;
  mappingCount: number;
}

export interface AiosellConflict {
  id: string;
  kind: string;
  detailCode: string | null;
  channel: string;
  bookingId: string;
  receivedAt: string;
  rooms: { arrival: string; departure: string; externalRoomId: string; externalRateId: string }[];
}

export async function readAiosellStatus(client: AppSupabaseClient, propertyId: string) {
  const { data, error } = await client.rpc("aiosell_status", { p_property_id: propertyId });
  return { status: data as AiosellStatus | null, error };
}

export async function readAiosellConflicts(client: AppSupabaseClient, propertyId: string) {
  const { data, error } = await client.rpc("aiosell_open_conflicts", { p_property_id: propertyId });
  return { conflicts: (data as unknown as AiosellConflict[] | null) ?? [], error };
}
