import type { Metadata, Route } from "next";
import Link from "next/link";
import { DataTableFrame, PageHeader } from "@/ui/workspace";
import {
  FileContext,
  ImportCounts,
  ImportSteps,
  reviewPriority,
  styles,
} from "../../_lib/workspace";
import { Alert } from "@/ui/alert";
import { Badge } from "@/ui/badge";
import { buttonClass } from "@/ui/button";
import { NotAllowed } from "../../_lib/not-allowed";
import {
  FINANCIAL_LABELS,
  OUTCOME_LABELS,
  OUTCOME_TONES,
  describeChange,
  requireImportStaff,
} from "../../_lib/services";

export const metadata: Metadata = { title: "Lote de importación" };

const RESULTS: Record<string, string> = {
  aplicada: "Importación aplicada en una sola transacción.",
  repetida: "Esta solicitud ya se había aplicado; no se repitió.",
};

export default async function ImportBatchPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ resultado?: string }>;
}) {
  const [{ id }, { resultado }] = await Promise.all([params, searchParams]);
  const { allowed, imports, actor } = await requireImportStaff();
  if (!allowed) return <NotAllowed />;
  const detail = await imports.getBatch(id);
  if (detail.status !== "ok") {
    return (
      <div className="max-w-xl space-y-4">
        <PageHeader title="Lote de importación" />
        <Alert tone="error">{detail.message}</Alert>
        <Link href={"/importar" as Route} className={buttonClass("secondary")}>
          Volver
        </Link>
      </div>
    );
  }
  const { batch, rows } = detail.data;
  const tz = new Intl.DateTimeFormat("es-CR", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: actor.property.timezone,
  });
  const stats: [string, number, string][] = [
    ["Filas", batch.rowCount, "batch-rows"],
    ["Creadas", batch.created, "batch-created"],
    ["Ya importadas", batch.alreadyImported, "batch-existing"],
    ["Actualizadas", batch.updated, "batch-updated"],
    ...(batch.changedSinceImport > 0
      ? [
          ["Cambiadas (revisar)", batch.changedSinceImport, "batch-changed"] as [
            string,
            number,
            string,
          ],
        ]
      : []),
    ["Duplicadas en el archivo", batch.duplicateInFile, "batch-duplicates"],
    ["En cuarentena", batch.quarantined, "batch-quarantined"],
    ["Resúmenes registrados", batch.summariesRecorded, "batch-summaries"],
    ["Pendientes de moneda", batch.summariesPendingCurrency, "batch-pending-currency"],
  ];

  return (
    <div className={styles.workspace}>
      {resultado && RESULTS[resultado] ? (
        <div data-testid="import-result">
          <Alert tone="success">{RESULTS[resultado]}</Alert>
        </div>
      ) : null}
      <PageHeader
        title="Lote de importación"
        eyebrow="DATOS DE CLOUDBEDS / RESULTADO"
        description={batch.fileName}
        actions={
          <>
            <Link href={"/importar/conciliar" as Route} className={buttonClass("secondary")}>
              Conciliar saldos importados
            </Link>
            <Link href={"/importar" as Route} className={buttonClass("ghost")}>
              Historial
            </Link>
          </>
        }
      />
      <ImportSteps current={3} />
      <FileContext>
        <span>Registrado: {tz.format(new Date(batch.createdAt))}</span>
        <span>Moneda: {batch.confirmedCurrency ?? "sin confirmar"}</span>
        <span data-testid="batch-data-date">
          {batch.exportDate
            ? `Exportado el ${batch.exportDate.split("-").reverse().join("/")}`
            : batch.latestBookedOn
              ? `Datos hasta al menos el ${batch.latestBookedOn.split("-").reverse().join("/")}`
              : "Fecha de los datos desconocida"}
        </span>
      </FileContext>
      <ImportCounts items={stats} />
      {batch.quarantined + batch.changedSinceImport + batch.summariesPendingCurrency > 0 ? (
        <Alert tone="warning" title="Quedan datos por revisar">
          El lote contiene filas en cuarentena o resúmenes pendientes de moneda. Esas filas no se
          importaron; el resto del lote sí. Revíselas en la lista de abajo.
          <p className="mt-2">
            <Link href={"/importar" as Route} className="underline">
              Revisar categorías y volver a cargar un archivo corregido
            </Link>
            . Las reservas cambiadas en Cloudbeds se actualizan al importar un reporte más reciente.
          </p>
        </Alert>
      ) : null}
      <details className={styles.disclosure}>
        <summary>Referencia del archivo y límites de corrección</summary>
        <p className={styles.note}>
          Lote {batch.id} · SHA-256 {batch.fileSha256}
        </p>
        <p className="mt-3 text-sm">
          Una aplicación fallida revierte su transacción. Este detalle muestra los resultados
          registrados; no ofrece un botón de deshacer. Una reversión por linaje requiere revisión y
          no puede borrar operaciones posteriores. Las filas cambiadas actualizaron la reserva
          existente con la versión de Cloudbeds; cada cambio queda registrado en este lote.
        </p>
      </details>
      <section id="excepciones">
        <h2 className="mb-4">Registros y excepciones del lote</h2>
        <DataTableFrame caption="Resultados registrados · excepciones primero">
          <thead className="bg-stone-50 text-left text-xs text-stone-600">
            <tr>
              <th scope="col" className="px-3 py-2">
                Fila
              </th>
              <th scope="col" className="px-3 py-2">
                N.º reserva origen
              </th>
              <th scope="col" className="px-3 py-2">
                Huésped
              </th>
              <th scope="col" className="px-3 py-2">
                Reserva
              </th>
              <th scope="col" className="px-3 py-2">
                Resultado
              </th>
              <th scope="col" className="px-3 py-2">
                Montos
              </th>
            </tr>
          </thead>
          <tbody>
            {[...rows]
              .sort((a, b) => reviewPriority(a.outcome) - reviewPriority(b.outcome))
              .map((r) => (
                <tr
                  key={r.rowNumber}
                  className="border-t border-stone-100 align-top"
                  data-testid="batch-detail-row"
                  data-source-id={r.sourceId ?? ""}
                  data-outcome={r.outcome}
                >
                  <td className="px-3 py-2 tabular-nums">{r.rowNumber}</td>
                  <td className="px-3 py-2 font-mono text-xs">{r.sourceId ?? "—"}</td>
                  <td className="px-3 py-2">{r.sourceData.name ?? "—"}</td>
                  <td className="px-3 py-2">
                    {r.reservationId && r.reservationCode ? (
                      <Link
                        href={`/reservas/${r.reservationId}` as Route}
                        className="text-brand-700 underline"
                      >
                        {r.reservationCode}
                      </Link>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="px-3 py-2">
                    <Badge className={OUTCOME_TONES[r.outcome]}>
                      {OUTCOME_LABELS[r.outcome] ?? r.outcome}
                    </Badge>
                    {r.changes.length > 0 ? (
                      <ul className="mt-1 space-y-0.5 text-xs" data-testid="batch-row-changes">
                        {r.changes.map((c) => {
                          const line = describeChange(c);
                          return (
                            <li key={c.field} data-field={c.field}>
                              <span className="font-medium">{line.label}:</span> {line.before} →{" "}
                              <strong>{line.after}</strong>
                            </li>
                          );
                        })}
                      </ul>
                    ) : null}
                    {r.reasons.length > 0 ? (
                      <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs text-stone-700">
                        {r.reasons.map((reason, i) => (
                          <li key={i} data-code={reason.code}>
                            {reason.message}
                          </li>
                        ))}
                      </ul>
                    ) : null}
                  </td>
                  <td className="px-3 py-2 text-xs">
                    {FINANCIAL_LABELS[r.financialOutcome] ?? r.financialOutcome}
                  </td>
                </tr>
              ))}
          </tbody>
        </DataTableFrame>
      </section>
    </div>
  );
}
