import type { Metadata } from "next";
import type { Route } from "next";
import Link from "next/link";
import { STATUS_LABELS } from "@/contracts/reservations";
import { authorize } from "@/modules/access";
import {
  BALANCE_LABELS,
  balanceState,
  folioTotals,
  formatFinanceMoney,
  KIND_LABELS,
  KIND_PERMISSION,
  METHOD_LABELS,
  OPEN_FOLIO_PERMISSION,
  POSTABLE_KINDS,
  RECONCILE_PERMISSION,
  REVERSE_PERMISSION,
  reversibleEntryIds,
  type FinanceEntry,
  type FolioDetail,
  type ImportSummaryEvidence,
} from "@/modules/finance";
import { createPaymentService, readPaymentConfig } from "@/modules/payments";
import { createUserClient } from "@/platform/supabase/server";
import { Alert } from "@/ui/alert";
import { Badge } from "@/ui/badge";
import { buttonClass } from "@/ui/button";
import { DataTableFrame, RecordHeader, SectionNav, StateLabel } from "@/ui/workspace";
import styles from "../../_ui/finance.module.css";
import {
  OpenFolioForm,
  PostEntryForm,
  ReconcileImportForm,
  ReverseEntryForm,
} from "../../_lib/forms";
import { PaymentsSection } from "../../_lib/payments-section";
import { requireFinanceStaff } from "../../_lib/services";

export const metadata: Metadata = { title: "Folios de la reserva" };

const RESULT_MESSAGES: Record<string, string> = {
  folio_abierto: "Folio abierto.",
  registrado_charge: "Cargo registrado.",
  registrado_tax: "Impuesto registrado.",
  registrado_payment: "Pago registrado. No se realizó ningún cobro a través de un proveedor.",
  registrado_refund:
    "Reembolso registrado. No se devolvió dinero a través de ningún proveedor desde PosadaOS.",
  registrado_adjustment: "Ajuste registrado.",
  revertido: "Movimiento revertido. El original se conserva con su reversión.",
  conciliado: "Saldo importado conciliado y registrado como saldo inicial.",
  repetida: "Esta solicitud ya se había guardado; no se aplicó dos veces.",
  enlace_creado:
    "Enlace de pago creado. El pago se registrará solo cuando el procesador lo confirme.",
  enlace_pendiente:
    "Cobro registrado como pendiente: no hay procesador de pagos configurado. No se cobró nada.",
  enlace_desconocido:
    "El procesador no respondió a tiempo. El resultado es desconocido: use «Verificar con el procesador».",
  enlace_creation_failed: "El procesador no pudo crear el enlace. No se cobró nada.",
  verificado: "Verificación con el procesador completada.",
  verificacion_no_disponible:
    "No se pudo verificar con el procesador en este momento. No se asumió ningún resultado.",
  reembolso_solicitado:
    "Reembolso solicitado al procesador. Queda pendiente hasta su confirmación; aún no se registró en el folio.",
  reembolso_verificado: "Verificación del reembolso con el procesador completada.",
  reembolso_no_encontrado:
    "El procesador aún no tiene ese reembolso. Sigue pendiente; no se registró nada.",
};

const BALANCE_TONES = {
  outstanding: "border-amber-300 bg-amber-50 text-amber-900",
  settled: "border-positive bg-positive-surface text-positive",
  credit: "border-sky-300 bg-sky-50 text-sky-900",
} as const;

function staffLabel(names: Record<string, string>, userId: string | null, selfId: string) {
  if (!userId) return "Sistema";
  if (userId === selfId) return `${names[userId] ?? "Usted"} (usted)`;
  return names[userId] ?? `Personal ${userId.slice(0, 8)}`;
}

function evidenceAmount(value: string | null, currency: string | null, scale?: number) {
  if (value === null) return "No reportado";
  if (!currency) return `${value} unidades menores (moneda no indicada)`;
  return formatFinanceMoney(value, currency, scale);
}

export default async function ReservationFoliosPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ resultado?: string }>;
}) {
  const [{ id }, { resultado }] = await Promise.all([params, searchParams]);
  const { actor, reservations, finance } = await requireFinanceStaff();
  const payments = createPaymentService(await createUserClient(), actor);
  const [reservation, view, attempts] = await Promise.all([
    reservations.getReservation(id),
    finance.getReservationFinance(id),
    payments.listForReservation(id),
  ]);
  const paymentConfig = readPaymentConfig();

  if (reservation.status !== "ok") {
    return (
      <div className="max-w-3xl space-y-4">
        <Alert tone="error" title="Reserva no disponible">
          {reservation.message}
        </Alert>
        <Link href={"/folios" as Route} className={buttonClass("secondary")}>
          Volver a folios
        </Link>
      </div>
    );
  }
  const r = reservation.data;
  const tz = actor.property.timezone;
  const when = new Intl.DateTimeFormat("es-CR", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: tz,
  });

  const header = (
    <>
      <RecordHeader
        title={r.guest.fullName}
        eyebrow="COBROS Y SALDOS / CUENTA DE RESERVA"
        back={{ href: "/folios", label: "Folios y saldos" }}
        description={
          <>
            Folio · cuenta de la reserva <span data-testid="reservation-code">{r.code}</span> ·
            Moneda de la reserva {r.currency}
          </>
        }
        status={<StateLabel>{STATUS_LABELS[r.status]}</StateLabel>}
        identity={
          <span className="text-sm">
            {r.items.map((item) => `${item.arrival} → ${item.departure}`).join(" · ")}
          </span>
        }
        actions={
          <>
            <Link href={`/reservas/${r.id}` as Route} className={buttonClass("secondary")}>
              Ver reserva
            </Link>
            <Link href={`/reservas/${r.id}/estadia` as Route} className={buttonClass("ghost")}>
              Llegada y salida
            </Link>
          </>
        }
      />
      <SectionNav
        label="Secciones de la cuenta"
        items={[
          { href: "#cuentas" as Route, label: "Saldos y movimientos" },
          { href: "#fuente" as Route, label: "Evidencia y criterios" },
        ]}
      />
    </>
  );

  if (view.status !== "ok") {
    return (
      <div className="max-w-5xl space-y-4">
        {header}
        <div data-testid="finance-unknown">
          <Alert tone="error" title="Saldo desconocido">
            {view.message} No se muestra un saldo: no se asume cero ni pagado.
          </Alert>
        </div>
      </div>
    );
  }

  const v = view.data;
  const openCurrencies = new Set(v.folios.map((f) => f.currency));
  const openable = v.currencies.map((c) => c.currency).filter((c) => !openCurrencies.has(c));
  const scales = new Map(v.currencies.map((c) => [c.currency, c.scale]));
  const postKinds = POSTABLE_KINDS.filter((k) => authorize(actor, KIND_PERMISSION[k]));
  const canReverse = authorize(actor, REVERSE_PERMISSION);
  const canReconcile = authorize(actor, RECONCILE_PERMISSION);
  const pendingImports = v.importSummaries.filter((s) => !s.reconciliation);

  return (
    <div className={styles.workspace}>
      {header}
      {resultado && RESULT_MESSAGES[resultado] ? (
        <div data-testid="finance-result">
          <Alert
            tone={
              resultado === "enlace_creation_failed"
                ? "error"
                : ["enlace_desconocido", "verificacion_no_disponible"].includes(resultado)
                  ? "warning"
                  : [
                        "enlace_pendiente",
                        "enlace_creado",
                        "verificado",
                        "reembolso_solicitado",
                        "reembolso_verificado",
                        "reembolso_no_encontrado",
                      ].includes(resultado)
                    ? "info"
                    : "success"
            }
          >
            {RESULT_MESSAGES[resultado]}
          </Alert>
        </div>
      ) : null}

      <section
        id="cuentas"
        data-testid="finance-status"
        data-unreconciled={String(v.summary.unreconciled)}
        className="space-y-2"
      >
        {v.folios.length === 0 ? (
          <Alert tone="info" title="Sin folio: saldo desconocido">
            Esta reserva aún no tiene folio. El saldo es desconocido (no cero) y la salida no se
            puede registrar hasta abrir un folio.
          </Alert>
        ) : v.summary.unreconciled ? (
          <Alert tone="error" title="Finanzas sin conciliar">
            Hay saldos importados pendientes de conciliación. Los montos del folio no son
            definitivos y la salida queda bloqueada hasta conciliar.
          </Alert>
        ) : null}
      </section>

      {v.folios.map((folio) => (
        <FolioCard
          key={folio.folioId}
          folio={folio}
          reservationId={r.id}
          unreconciled={v.summary.unreconciled}
          names={v.staffNames}
          selfId={actor.userId}
          when={when}
          postKinds={postKinds}
          canReverse={canReverse}
        >
          <PaymentsSection
            actor={actor}
            folio={folio}
            reservationId={r.id}
            attempts={attempts.status === "ok" ? attempts.data : null}
            config={paymentConfig}
            when={when}
          />
        </FolioCard>
      ))}

      {openable.length > 0 && authorize(actor, OPEN_FOLIO_PERMISSION) ? (
        <section className={styles.section}>
          <h2 className="mb-3 text-sm font-semibold">
            {v.folios.length === 0 ? "Abrir el primer folio" : "Abrir folio en otra moneda"}
          </h2>
          <OpenFolioForm
            reservationId={r.id}
            currencies={openable}
            idempotencyKey={crypto.randomUUID()}
          />
          <p className="mt-2 text-xs text-stone-600">
            Cada moneda tiene su propio folio y saldo; no se convierten montos entre monedas.
          </p>
        </section>
      ) : null}

      {v.importSummaries.length > 0 ? (
        <section className={`${styles.section} space-y-3`} aria-labelledby="imports-heading">
          <h2 id="imports-heading" className="text-sm font-semibold">
            Saldos importados (evidencia de origen)
          </h2>
          <p className="text-xs text-stone-600">
            Un resumen importado es evidencia, no un movimiento. Solo se convierte en saldo inicial
            mediante una conciliación explícita con el saldo exacto reportado por la fuente.
          </p>
          {v.importSummaries.map((s) => (
            <ImportEvidence
              key={s.id}
              summary={s}
              reservationId={r.id}
              scales={scales}
              currencies={v.currencies}
              canReconcile={canReconcile}
              competing={pendingImports.length > 1}
              names={v.staffNames}
              selfId={actor.userId}
              when={when}
            />
          ))}
        </section>
      ) : null}

      <p id="fuente" className={styles.note}>
        Los movimientos manuales (efectivo, transferencia, externo) registran dinero que ya se movió
        fuera del sistema. Los marcados «Procesador · verificado» provienen solo de evidencia
        autenticada del procesador de pagos. Los movimientos no se editan ni se borran: se corrigen
        con reversiones o ajustes. Cancelar una reserva no autoriza un reembolso.
      </p>
    </div>
  );
}

function FolioCard({
  folio,
  reservationId,
  unreconciled,
  names,
  selfId,
  when,
  postKinds,
  canReverse,
  children,
}: {
  children?: React.ReactNode;
  folio: FolioDetail;
  reservationId: string;
  unreconciled: boolean;
  names: Record<string, string>;
  selfId: string;
  when: Intl.DateTimeFormat;
  postKinds: (typeof POSTABLE_KINDS)[number][];
  canReverse: boolean;
}) {
  const fmt = (minor: string) => formatFinanceMoney(minor, folio.currency, folio.scale);
  const totals = folioTotals(folio.entries);
  const state = balanceState(folio.balanceMinor);
  const reversible = reversibleEntryIds(folio.entries);
  const byId = new Map(folio.entries.map((e) => [e.id, e]));
  const reversedBy = new Map(
    folio.entries.filter((e) => e.reversesEntryId).map((e) => [e.reversesEntryId!, e]),
  );

  return (
    <section
      className={`${styles.register} space-y-5`}
      aria-labelledby={`folio-${folio.folioId}`}
      data-testid="folio"
      data-currency={folio.currency}
    >
      <div className={styles.balance}>
        <div>
          <h2 id={`folio-${folio.folioId}`} className="text-base font-semibold">
            Folio {folio.currency}
          </h2>
          <p className="text-xs text-stone-500">Revisión {folio.revision}</p>
        </div>
        <div
          className="text-right"
          data-testid="folio-balance"
          data-currency={folio.currency}
          data-state={unreconciled ? "unreconciled" : state}
          data-minor={folio.balanceMinor}
        >
          <p className={styles.balanceValue}>{fmt(folio.balanceMinor)}</p>
          {unreconciled ? (
            <Badge className="border-red-300 bg-red-50 text-red-900">Sin conciliar</Badge>
          ) : (
            <Badge className={BALANCE_TONES[state]}>{BALANCE_LABELS[state]}</Badge>
          )}
        </div>
      </div>

      <dl className={styles.metrics}>
        <div>
          <dt className="text-xs text-stone-500">Cargos</dt>
          <dd className="tabular-nums">{fmt(totals.chargesMinor)}</dd>
        </div>
        <div>
          <dt className="text-xs text-stone-500">Impuestos</dt>
          <dd className="tabular-nums">{fmt(totals.taxesMinor)}</dd>
        </div>
        <div>
          <dt className="text-xs text-stone-500">Ajustes</dt>
          <dd className="tabular-nums">{fmt(totals.adjustmentsMinor)}</dd>
        </div>
        <div>
          <dt className="text-xs text-stone-500">Pagos recibidos</dt>
          <dd className="tabular-nums" data-testid="folio-payments">
            {fmt(totals.paymentsMinor)}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-stone-500">De ellos, depósitos</dt>
          <dd className="tabular-nums">{fmt(totals.depositsMinor)}</dd>
        </div>
        <div>
          <dt className="text-xs text-stone-500">Reembolsos entregados</dt>
          <dd className="tabular-nums">{fmt(totals.refundsMinor)}</dd>
        </div>
      </dl>
      <p className="text-xs text-stone-500">
        Cargos e impuestos son ingresos devengados; pagos y reembolsos son movimientos de caja.
      </p>

      <DataTableFrame
        caption={`Movimientos del folio ${folio.currency} · historial conservado`}
        state={
          folio.entries.length === 0 ? (
            <p className="text-sm text-stone-600">
              Sin movimientos. Saldo en {folio.currency}: {fmt("0")} (folio abierto y sin cargos).
            </p>
          ) : undefined
        }
      >
        <thead className="text-left text-xs text-stone-500">
          <tr>
            <th scope="col" className="py-2 pr-3">
              Fecha
            </th>
            <th scope="col" className="py-2 pr-3">
              Tipo
            </th>
            <th scope="col" className="py-2 pr-3">
              Descripción y motivo
            </th>
            <th scope="col" className="py-2 pr-3">
              Registrado por
            </th>
            <th scope="col" className="py-2 pr-3 text-right">
              Monto
            </th>
            <th scope="col" className="py-2">
              <span className="sr-only">Acciones</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {folio.entries.map((e) => (
            <EntryRow
              key={e.id}
              entry={e}
              fmt={fmt}
              when={when}
              who={staffLabel(names, e.createdBy, selfId)}
              original={e.reversesEntryId ? byId.get(e.reversesEntryId) : undefined}
              reversal={reversedBy.get(e.id)}
              action={
                canReverse && reversible.has(e.id) ? (
                  <ReverseEntryForm
                    reservationId={reservationId}
                    folioId={folio.folioId}
                    entryId={e.id}
                    label={e.description}
                    idempotencyKey={crypto.randomUUID()}
                  />
                ) : null
              }
            />
          ))}
        </tbody>
      </DataTableFrame>
      {!canReverse && folio.entries.length > 0 ? (
        <p className="text-xs text-stone-600" data-testid="reverse-unavailable">
          Solo un propietario/a (o personal con permiso de reversión) puede revertir movimientos o
          registrar ajustes.
        </p>
      ) : null}

      {postKinds.length > 0 ? (
        <div className="border-t border-stone-100 pt-4">
          <h3 className="mb-2 text-sm font-semibold">Registrar movimiento</h3>
          <PostEntryForm
            reservationId={reservationId}
            folioId={folio.folioId}
            currency={folio.currency}
            scale={folio.scale}
            kinds={postKinds}
            idempotencyKey={crypto.randomUUID()}
          />
        </div>
      ) : (
        <p className="text-sm text-stone-600">Su rol no puede registrar movimientos financieros.</p>
      )}
      {children}
    </section>
  );
}

function EntryRow({
  entry: e,
  fmt,
  when,
  who,
  original,
  reversal,
  action,
}: {
  entry: FinanceEntry;
  fmt: (minor: string) => string;
  when: Intl.DateTimeFormat;
  who: string;
  original?: FinanceEntry;
  reversal?: FinanceEntry;
  action: React.ReactNode;
}) {
  return (
    <tr
      className="border-t border-stone-100 align-top"
      data-testid="ledger-entry"
      data-kind={e.kind}
      data-minor={e.amountMinor}
      data-reversed={reversal ? "true" : "false"}
      data-source={e.source}
    >
      <td className="py-2 pr-3 whitespace-nowrap">
        <time dateTime={e.occurredAt}>{when.format(new Date(e.occurredAt))}</time>
      </td>
      <td className="py-2 pr-3">
        {KIND_LABELS[e.kind]}
        {e.isDeposit ? " · depósito" : ""}
        {e.source === "import_opening" ? " · saldo inicial importado" : ""}
        {e.source === "processor" ? (
          <Badge className="ml-1 border-sky-300 bg-sky-50 text-sky-900">
            <span data-testid="processor-badge">Procesador · verificado</span>
          </Badge>
        ) : (e.kind === "payment" || e.kind === "refund") && e.source === "manual" ? (
          <Badge className="ml-1 border-stone-300 bg-white text-stone-700">Registro manual</Badge>
        ) : null}
        {reversal ? (
          <Badge className="ml-1 border-stone-300 bg-stone-100 text-stone-700">Revertido</Badge>
        ) : null}
      </td>
      <td className="py-2 pr-3">
        <p className={reversal ? "text-stone-500 line-through" : undefined}>{e.description}</p>
        {original ? (
          <p className="text-xs text-stone-600">Revierte: {original.description}</p>
        ) : null}
        {e.reason ? <p className="text-xs text-stone-600">Motivo: {e.reason}</p> : null}
        {e.paymentMethod ? (
          <p className="text-xs text-stone-600">
            {e.source === "processor" ? "Procesador de pagos" : METHOD_LABELS[e.paymentMethod]}
            {e.sourceReference ? ` · Ref. ${e.sourceReference}` : ""}
          </p>
        ) : null}
      </td>
      <td className="py-2 pr-3">{who}</td>
      <td className="py-2 pr-3 text-right whitespace-nowrap tabular-nums">{fmt(e.amountMinor)}</td>
      <td className="py-2">{action}</td>
    </tr>
  );
}

function ImportEvidence({
  summary: s,
  reservationId,
  scales,
  currencies,
  canReconcile,
  competing,
  names,
  selfId,
  when,
}: {
  summary: ImportSummaryEvidence;
  reservationId: string;
  scales: Map<string, number>;
  currencies: { currency: string; scale: number }[];
  canReconcile: boolean;
  competing: boolean;
  names: Record<string, string>;
  selfId: string;
  when: Intl.DateTimeFormat;
}) {
  const scale = s.currency ? scales.get(s.currency) : undefined;
  return (
    <div
      className={`${styles.section} space-y-3`}
      data-testid="import-summary"
      data-state={s.reconciliation ? "reconciled" : "pending"}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
        <p className="font-medium">
          {s.source} · {s.sourceReference} · estado de origen “{s.sourceStatus}”
        </p>
        {s.reconciliation ? (
          <Badge className="border-brand-100 bg-brand-50 text-brand-900">Conciliado</Badge>
        ) : (
          <Badge className="border-amber-300 bg-amber-50 text-amber-900">
            Pendiente de conciliar
          </Badge>
        )}
      </div>
      <dl className="grid grid-cols-1 gap-2 text-sm lg:grid-cols-4">
        <div>
          <dt className="text-xs text-stone-500">Moneda de origen</dt>
          <dd>{s.currency ?? "No indicada"}</dd>
        </div>
        <div>
          <dt className="text-xs text-stone-500">Total reportado</dt>
          <dd className="tabular-nums">{evidenceAmount(s.totalMinor, s.currency, scale)}</dd>
        </div>
        <div>
          <dt className="text-xs text-stone-500">Pagado reportado</dt>
          <dd className="tabular-nums">{evidenceAmount(s.paidMinor, s.currency, scale)}</dd>
        </div>
        <div>
          <dt className="text-xs text-stone-500">Saldo reportado</dt>
          <dd className="tabular-nums">
            {evidenceAmount(s.reportedBalanceMinor, s.currency, scale)}
          </dd>
        </div>
      </dl>
      {s.reconciliation ? (
        <p className="text-xs text-stone-600">
          Conciliado en {s.reconciliation.currency} con saldo inicial{" "}
          {formatFinanceMoney(
            s.reconciliation.openingAmountMinor,
            s.reconciliation.currency,
            scales.get(s.reconciliation.currency),
          )}{" "}
          por {staffLabel(names, s.reconciliation.confirmedBy, selfId)} el{" "}
          {when.format(new Date(s.reconciliation.confirmedAt))}. Motivo: {s.reconciliation.reason}
        </p>
      ) : s.reportedBalanceMinor === null ? (
        <p className="text-sm text-stone-700">
          La fuente no reporta saldo. Queda pendiente de revisión de la importación; no se calcula
          total menos pagado.
        </p>
      ) : competing ? (
        <p className="text-sm text-stone-700">
          Hay varios resúmenes pendientes para esta reserva. Requieren revisión de la importación
          por lote.
        </p>
      ) : canReconcile ? (
        <ReconcileImportForm
          reservationId={reservationId}
          summaryId={s.id}
          sourceCurrency={s.currency}
          currencies={currencies}
          idempotencyKey={crypto.randomUUID()}
        />
      ) : (
        <p className="text-sm text-stone-700" data-testid="reconcile-unavailable">
          Solo un propietario/a puede conciliar un saldo importado.
        </p>
      )}
    </div>
  );
}
