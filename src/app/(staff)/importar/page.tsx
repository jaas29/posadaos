import type { Metadata, Route } from "next";
import Link from "next/link";
import { DataTableFrame, PageHeader } from "@/ui/workspace";
import { FileContext, ImportSteps, styles } from "./_lib/workspace";
import { Alert } from "@/ui/alert";
import { buttonClass } from "@/ui/button";
import { UploadForm } from "./_lib/forms";
import { NotAllowed } from "./_lib/not-allowed";
import { requireImportStaff } from "./_lib/services";

export const metadata: Metadata = { title: "Importar" };

export default async function ImportPage() {
  const { allowed, imports, actor } = await requireImportStaff();
  if (!allowed) return <NotAllowed />;
  const batches = await imports.listBatches();
  const tz = new Intl.DateTimeFormat("es-CR", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: actor.property.timezone,
  });

  return (
    <div className={styles.workspace}>
      <PageHeader
        title="Importar reservas desde Cloudbeds"
        eyebrow="DATOS DE CLOUDBEDS / ARCHIVOS"
        description="Cargue un reporte, revise sus filas y aplique solo los datos admitidos. No se conecta a la API de Cloudbeds."
        actions={
          <Link href={"/importar/conciliar" as Route} className={buttonClass("secondary")}>
            Conciliar saldos importados
          </Link>
        }
      />
      <ImportSteps current={1} />
      <div className={styles.upload}>
        <section className={styles.surface} aria-labelledby="cargar-archivo">
          <h2 id="cargar-archivo" className="mb-4">
            1. Seleccionar archivo
          </h2>
          <UploadForm />
        </section>
        <aside className={styles.context}>
          <h2>Antes de importar</h2>
          <p>
            La vista previa no crea reservas ni movimientos. Confirme la moneda del reporte y revise
            las excepciones antes de aplicar.
          </p>
          <p className="mt-3">
            El mismo archivo no duplica reservas. Las reservas que cambiaron en Cloudbeds se
            actualizan con la versión del archivo y la vista previa muestra cada cambio antes de
            aplicar. Una reserva que no aparece en el archivo nunca se cancela.
          </p>
          <p className="mt-3">
            Los montos de origen son evidencia; no son cargos ni instrucciones de cobro.
          </p>
        </aside>
      </div>
      <FileContext>La fecha de carga no indica cuándo se exportaron los datos.</FileContext>
      <section className="space-y-3">
        <h2 className="text-base font-semibold">Historial de importaciones</h2>
        {batches.status !== "ok" ? (
          <Alert tone="error">{batches.message}</Alert>
        ) : batches.data.length === 0 ? (
          <p className="text-sm text-stone-600">Todavía no se ha aplicado ninguna importación.</p>
        ) : (
          <div data-testid="batch-history">
            <DataTableFrame caption="Historial de archivos aplicados · hasta 50 registros · fecha de registro en el hotel">
              <thead>
                <tr>
                  <th scope="col">Archivo / registro</th>
                  <th scope="col">Moneda</th>
                  <th scope="col">Reservas</th>
                  <th scope="col">Por revisar</th>
                  <th scope="col">Evidencia financiera</th>
                  <th scope="col">Detalle</th>
                </tr>
              </thead>
              <tbody>
                {batches.data.map((b) => (
                  <tr key={b.id} data-testid="batch-row">
                    <td>
                      <strong>{b.fileName}</strong>
                      <p className="mt-1 text-xs text-stone-600">
                        Registrado: {tz.format(new Date(b.createdAt))}
                      </p>
                      <p className="mt-1 text-xs">{b.rowCount} filas</p>
                    </td>
                    <td>{b.confirmedCurrency ?? "Sin confirmar"}</td>
                    <td className="tabular-nums">
                      <p>
                        Creadas: <span data-testid="batch-created">{b.created}</span>
                      </p>
                      <p>Ya importadas: {b.alreadyImported}</p>
                      <p>Duplicadas: {b.duplicateInFile}</p>
                    </td>
                    <td className="tabular-nums">
                      <p>Actualizadas: {b.updated}</p>
                      <p>Cuarentena: {b.quarantined}</p>
                      <p>Pendientes de moneda: {b.summariesPendingCurrency}</p>
                    </td>
                    <td className="tabular-nums">
                      {b.summariesRecorded} resúmenes registrados
                      <p className="mt-1 text-xs text-stone-600">Sin cargos ni pagos</p>
                    </td>
                    <td>
                      <Link
                        href={`/importar/lotes/${b.id}` as Route}
                        className="text-brand-700 underline"
                      >
                        Ver detalle
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </DataTableFrame>
          </div>
        )}
      </section>
    </div>
  );
}
