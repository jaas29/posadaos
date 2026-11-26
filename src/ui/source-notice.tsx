import Link from "next/link";
import type { Route } from "next";

export type SourceCoverage = "complete" | "partial" | "unknown" | "unavailable";
type SourceData =
  | { kind: "local"; label: string }
  | { kind: "file" | "mirror"; label: string; asOf: string | null; asOfLabel: string }
  | { kind: "unknown"; label: string };
export interface SourceNoticeProps {
  source: SourceData;
  coverage?: SourceCoverage;
  description?: string;
  detail?: { href: Route; label: string };
}
const COVERAGE: Record<SourceCoverage, string> = {
  complete: "Cobertura completa",
  partial: "Cobertura parcial",
  unknown: "Cobertura no verificada",
  unavailable: "Fuente no disponible",
};
/** Explicit read evidence only. This component never authorizes selling or interprets demo mode. */
export function SourceNotice({ source, coverage, description, detail }: SourceNoticeProps) {
  return (
    <div className="source-notice" aria-label="Fuente de datos">
      <strong>{source.label}</strong>
      {source.kind === "file" || source.kind === "mirror" ? (
        <span>
          {source.asOfLabel}: {source.asOf ?? "Fecha desconocida"}
        </span>
      ) : null}
      {coverage ? (
        <span className={coverage === "complete" ? "text-stone-600" : "font-medium text-attention"}>
          {COVERAGE[coverage]}
        </span>
      ) : null}
      {description ? <span>{description}</span> : null}
      {detail ? <Link href={detail.href}>{detail.label}</Link> : null}
    </div>
  );
}
