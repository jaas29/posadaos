import type { OperationResult } from "@/contracts/result";
import { formatLocalDate } from "@/contracts/dates";
import { getImportFreshness, type ImportFreshness } from "@/modules/migration";
import { createUserClient } from "@/platform/supabase/server";
import { StateLabel } from "@/ui/workspace";

/** "de hoy" / "de ayer" / "de hace N días" for the import's upload time. */
export function importAge(importedAt: string, now: Date = new Date()): string {
  const days = Math.max(
    0,
    Math.floor((now.getTime() - new Date(importedAt).getTime()) / 86_400_000),
  );
  if (days === 0) return "importación de hoy";
  if (days === 1) return "importación de ayer";
  return `importación de hace ${days} días`;
}

export function freshnessText(f: ImportFreshness, now: Date = new Date()): string {
  const when = f.asOf
    ? `${f.confirmed ? "hasta el" : "hasta al menos el"} ${formatLocalDate(f.asOf)}`
    : "de fecha desconocida";
  return `Datos de Cloudbeds ${when} (${importAge(f.importedAt, now)})`;
}

export type FreshnessResult = OperationResult<ImportFreshness | null>;

/** Reads the data date of the imported Cloudbeds snapshot for the signed-in staff member. */
export async function readImportFreshness(propertyId: string): Promise<FreshnessResult> {
  return getImportFreshness(await createUserClient(), propertyId);
}

/**
 * Data date of the imported Cloudbeds snapshot for Hoy/calendario. Renders nothing for
 * properties without imports; an unreadable date is stated, never hidden.
 */
export function ImportFreshnessNote({ result }: { result: FreshnessResult }) {
  if (result.status !== "ok") {
    return (
      <p data-testid="import-freshness">
        <StateLabel tone="attention">Fecha de los datos importados no disponible</StateLabel>
      </p>
    );
  }
  if (!result.data) return null;
  return (
    <p data-testid="import-freshness">
      <StateLabel tone="information">{freshnessText(result.data)}</StateLabel>
    </p>
  );
}
