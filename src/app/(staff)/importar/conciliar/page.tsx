import type { Metadata, Route } from "next";
import Link from "next/link";
import { formatFinanceMoney, RECONCILE_PERMISSION } from "@/modules/finance";
import { PageHeader, StateLabel } from "@/ui/workspace";
import { FileContext, ImportSteps, styles } from "../_lib/workspace";
import { Alert } from "@/ui/alert";
import { buttonClass } from "@/ui/button";
import { ReconcileForm } from "../_lib/forms";
import { NotAllowed } from "../_lib/not-allowed";
import { requireImportStaff } from "../_lib/services";

export const metadata: Metadata = { title: "Conciliar saldos importados" };

const RESULTS: Record<string, string> = {
  conciliado: "Saldo conciliado y registrado como saldo inicial del folio.",
  repetida: "Esta conciliación ya se había guardado; no se aplicó dos veces.",
};

function evidence(value: string | null, currency: string | null, scales: Map<string, number>) {
  if (value === null) return "No reportado";
  if (!currency) return `${value} unidades menores (moneda sin confirmar)`;
  return formatFinanceMoney(value, currency, scales.get(currency));
}

export default async function ReconcileImportsPage({
  searchParams,
}: {
  searchParams: Promise<{ resultado?: string }>;
}) {
  const { resultado } = await searchParams;
  const { allowed, imports, actor } = await requireImportStaff();
  if (!allowed) return <NotAllowed />;
  if (!actor.permissions.has(RECONCILE_PERMISSION)) {
    return <NotAllowed message="Solo un propietario/a puede conciliar saldos importados." />;
  }
  const [candidates, currencies] = await Promise.all([
    imports.listReconcileCandidates(),
    imports.finance.listCurrencies(),
  ]);
  const scales = new Map((currencies ?? []).map((c) => [c.currency, c.scale]));

  return (
    <div className={styles.workspace}>
      {resultado && RESULTS[resultado] ? (
        <div data-testid="reconcile-result">
          <Alert tone="success">{RESULTS[resultado]}</Alert>
        </div>
      ) : null}
      <PageHeader
        title="Conciliar saldos importados"
        eyebrow="DATOS DE CLOUDBEDS / CONCILIAR"
        description="Revise la evidencia de cada reserva y confirme el saldo inicial. Solo un propietario/a puede registrarlo."
        actions={
          <Link href={"/importar" as Route} className={buttonClass("ghost")}>
            Volver a importar
          </Link>
        }
      />
      <ImportSteps current={4} />
      <FileContext />
      <p className="max-w-4xl text-sm text-stone-600">
        El total, lo pagado y el saldo son evidencia del reporte, no transacciones. Hasta conciliar,
        las finanzas de la reserva siguen sin conciliar y la salida está bloqueada. Se registra un
        único saldo inicial igual al saldo reportado; nunca se calcula total menos pagado ni se
        infieren deudas o reembolsos de reservas canceladas o no presentadas.
      </p>
      <p className={styles.note}>
        Se muestran hasta 500 resúmenes pendientes; no es un recuento completo del archivo.
      </p>
      {candidates.status !== "ok" ? (
        <Alert tone="error">{candidates.message}</Alert>
      ) : candidates.data.length === 0 ? (
        <p className="text-sm text-stone-600" data-testid="reconcile-empty">
          No hay resúmenes importados pendientes de conciliar.
        </p>
      ) : (
        <ul className="space-y-4">
          {candidates.data.map((s) => (
            <li
              key={s.id}
              className={styles.surface}
              data-testid="reconcile-candidate"
              data-source-id={s.sourceReference}
            >
              <div className="mb-5 flex flex-wrap items-baseline justify-between gap-2 text-sm">
                <p>
                  <span className="text-lg font-semibold">{s.guestName ?? "Huésped"}</span> ·
                  Reserva{" "}
                  <Link
                    href={`/folios/reserva/${s.reservationId}` as Route}
                    className="text-brand-700 underline"
                  >
                    {s.reservationCode ?? s.reservationId.slice(0, 8)}
                  </Link>{" "}
                  · Origen <span className="font-mono text-xs">{s.sourceReference}</span> ·{" "}
                  {s.sourceStatus}
                </p>
              </div>
              <div className={styles.reconcile}>
                <dl className={styles.evidence}>
                  <div>
                    <dt className="text-xs text-stone-500">Total general</dt>
                    <dd>{evidence(s.totalMinor, s.currency, scales)}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-stone-500">Monto pagado</dt>
                    <dd>{evidence(s.paidMinor, s.currency, scales)}</dd>
                  </div>
                  <div>
                    <dt className="text-xs text-stone-500">Saldo reportado</dt>
                    <dd className="font-semibold" data-testid="reported-balance">
                      {evidence(s.reportedBalanceMinor, s.currency, scales)}
                    </dd>
                  </div>
                </dl>
                <div>
                  <div className="mb-4">
                    <StateLabel tone="attention">Pendiente de conciliación</StateLabel>
                  </div>
                  {s.reportedBalanceMinor === null ? (
                    <Alert tone="info">
                      El origen no reporta saldo: queda pendiente de revisión. No se calcula a
                      partir del total menos lo pagado.
                    </Alert>
                  ) : (
                    <ReconcileForm
                      summaryId={s.id}
                      reference={`${s.sourceReference} · ${s.currency ?? "moneda desconocida"}`}
                      sourceCurrency={s.currency}
                      currencies={(currencies ?? []).map((c) => c.currency)}
                      idempotencyKey={crypto.randomUUID()}
                    />
                  )}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
