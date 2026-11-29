import type { SqlQueryable } from "../postgres-repository";
import type { ChannelService } from "../service";
import type { AiosellClient } from "./client";
import { AIOSELL_HOTEL, AIOSELL_PROVIDER } from "./config";
import { enqueueAiosellBooking, normalizeAiosellBooking } from "./inbound";

export function createAiosellSync(
  sql: SqlQueryable,
  channels: ChannelService,
  client: AiosellClient,
  fictionalReplay = false,
) {
  return {
    async runOnce() {
      const { rows } = await sql.query("select public.aiosell_prepare() as state");
      const state = (
        rows[0] as {
          state: {
            propertyId: string;
            pull: boolean;
            startDate: string;
            endDate: string;
          } | null;
        }
      ).state;
      if (!state) return null;
      await sql.query("select public.ota_ari_plan($1)", [state.propertyId]);
      if (!state.pull) return null;
      let code: string | null = null;
      try {
        const result = await client.fetchData("reservation", state.startDate, state.endDate);
        if (result.outcome !== "ok")
          code =
            result.outcome.kind === "succeeded" ? "aiosell_fetch_invalid" : result.outcome.code;
        else if (!Array.isArray(result.json)) code = "aiosell_fetch_invalid";
        else {
          for (const item of result.json) {
            if (
              typeof item?.hotelCode === "string" &&
              item.hotelCode.trim().toLowerCase() !== AIOSELL_HOTEL
            )
              continue;
            const event = normalizeAiosellBooking(item, fictionalReplay);
            if (!event) {
              code = "aiosell_fetch_event_invalid";
              continue;
            }
            if (!(await enqueueAiosellBooking(channels, state.propertyId, event, new Date()))) {
              code = "aiosell_inbox_unavailable";
              break;
            }
          }
        }
      } catch {
        code = "aiosell_fetch_failed";
      }
      await sql.query("select public.ota_record_pull($1, $2, $3, $4)", [
        state.propertyId,
        AIOSELL_PROVIDER,
        code === null,
        code,
      ]);
      return code;
    },
  };
}
