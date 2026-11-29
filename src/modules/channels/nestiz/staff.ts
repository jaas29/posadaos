import type { AppSupabaseClient } from "@/platform/supabase/types";

export interface NestizStatus {
  account: { account_ref: string; enabled: boolean } | null;
  sync: {
    last_pull_at: string | null;
    last_pull_ok_at: string | null;
    last_error_code: string | null;
    bookings_received: number;
    last_full_sync_at: string | null;
    last_reconcile_at: string | null;
    reconcile_mismatches: number;
  } | null;
  mappings: number;
  mirrors: { active: number; synced: number; failed: number } | null;
  open_conflicts: number;
  jobs_attention: number;
  calendar_nights: number;
}

export interface NestizConflict {
  id: string;
  kind: string;
  receivedAt: string;
  externalId: string;
  origin: string | null;
  code: string | null;
  totalMinor: string | null;
  currency: string | null;
  rooms: {
    arrival: string;
    departure: string;
    listing: string;
    roomType: string | null;
    adults: number;
    children: number;
  }[];
}

export async function readNestizStatus(client: AppSupabaseClient, propertyId: string) {
  const { data, error } = await client.rpc("nestiz_status", { p_property_id: propertyId });
  return { status: data as NestizStatus | null, error };
}
