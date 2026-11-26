import { getActor } from "@/modules/access";
import {
  EXPORT_KINDS,
  createReportingService,
  parseReportQuery,
  type ExportKind,
} from "@/modules/reporting";
import { preferredPropertyId } from "@/platform/current-property";
import { createUserClient } from "@/platform/supabase/server";

const STATUS: Record<string, number> = {
  denied: 403,
  validation: 400,
  not_found: 404,
  retryable_failure: 503,
};

function text(message: string, status: number) {
  return new Response(message, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
}

/** Owner CSV export; the database function enforces reports.owner on every request. */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const kind = url.searchParams.get("tipo") ?? "metricas";
  if (!(EXPORT_KINDS as readonly string[]).includes(kind)) {
    return text("Tipo de exportación no válido.", 400);
  }
  const client = await createUserClient();
  const actor = await getActor(client, await preferredPropertyId());
  if (actor.status !== "ok") return text(actor.message, actor.status === "denied" ? 403 : 503);
  const query = parseReportQuery({
    desde: url.searchParams.get("desde"),
    hasta: url.searchParams.get("hasta"),
    fecha: url.searchParams.get("fecha"),
  });
  if (query.status !== "ok") return text(query.message, 400);
  const result = await createReportingService(client, actor.data).exportReport(
    kind as ExportKind,
    query.data,
  );
  if (result.status !== "ok") return text(result.message, STATUS[result.status] ?? 409);
  // UTF-8 BOM so spreadsheet programs read Spanish accents correctly.
  return new Response(`﻿${result.data.body}`, {
    headers: {
      "content-type": result.data.contentType,
      "content-disposition": `attachment; filename="${result.data.filename}"`,
      "cache-control": "no-store",
    },
  });
}
