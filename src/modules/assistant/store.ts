// Supabase-backed AssistantStore. Reads run under RLS with the staff member's user-scoped
// client; reserve_assistant_quota and complete_assistant_quota only write assistant accounting.
import type { Actor } from "@/contracts/access";
import type { OperationResult } from "@/contracts/result";
import type { AppSupabaseClient } from "@/platform/supabase/types";
import { DEFAULT_DAILY_LIMIT, parseHotelFacts, type AssistantSettings } from "./hotel-facts";
import type { AssistantStore, AuditEntry } from "./ports";

function failure(code: string): OperationResult<never> {
  const correlationId = crypto.randomUUID();
  console.error("[assistant] store failure", { code, correlationId });
  return {
    status: "retryable_failure",
    code,
    message: `No se pudo acceder a la configuración del asistente (referencia ${correlationId.slice(0, 8)}).`,
    correlationId,
  };
}

export function createAssistantStore(client: AppSupabaseClient, actor: Actor): AssistantStore {
  const propertyId = actor.property.id;
  return {
    async getSettings(): Promise<OperationResult<AssistantSettings | null>> {
      const { data, error } = await client
        .from("assistant_settings")
        .select("hotel_facts, fixture_provider, daily_request_limit")
        .eq("property_id", propertyId)
        .maybeSingle();
      if (error) return failure("settings_unavailable");
      if (!data) return { status: "ok", data: null };
      return {
        status: "ok",
        data: {
          hotelFacts: parseHotelFacts(data.hotel_facts),
          fixtureProvider: data.fixture_provider === true,
          dailyRequestLimit: data.daily_request_limit ?? DEFAULT_DAILY_LIMIT,
        },
      };
    },

    async reserve(entry) {
      const { data, error } = await client.rpc("reserve_assistant_quota", {
        p_property_id: propertyId,
        p_kind: entry.kind,
        p_provider: entry.provider,
        p_model: entry.model,
        p_subject_id: entry.subjectId ?? undefined,
      });
      if (error) {
        if (error.code === "PT403" || error.code === "PT401")
          return {
            status: "denied",
            code: "permission_denied",
            message: "Su acceso al asistente de este hotel ya no está autorizado.",
          };
        return failure("quota_unavailable");
      }
      return { status: "ok", data: typeof data === "string" ? data : null };
    },

    async record(entry: AuditEntry & { reservationId: string }): Promise<OperationResult<string>> {
      const { data, error } = await client.rpc("complete_assistant_quota", {
        p_reservation_id: entry.reservationId,
        p_property_id: propertyId,
        p_kind: entry.kind,
        p_subject_id: entry.subjectId ?? undefined,
        p_outcome: entry.outcome,
        p_provider: entry.provider,
        p_model: entry.model,
        p_usage: entry.usage,
        p_reference_ids: entry.referenceIds,
        p_flags: entry.flags,
        p_suggestion_sha256: entry.suggestionSha256 ?? undefined,
        p_suggestion_length: entry.suggestionLength ?? undefined,
      });
      if (error || typeof data !== "string") return failure("audit_not_recorded");
      return { status: "ok", data };
    },
  };
}
