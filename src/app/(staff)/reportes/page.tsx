import type { Metadata } from "next";
import { addDays, formatLocalDate, localToday } from "@/contracts/dates";
import { SOURCE_LABELS, STATUS_LABELS } from "@/contracts/reservations";
import { authorize } from "@/modules/access";
import {
  EXPORT_KINDS,
  createReportingService,
  defaultReportQuery,
  formatMoney,
  formatPercent,
  getMetricDefinition,
  parseReportQuery,
  scaleFor,
  type MetricId,
  type MetricReport,
  type ReadinessState,
} from "@/modules/reporting";
import { createUserClient } from "@/platform/supabase/server";
import { Alert } from "@/ui/alert";
import { buttonClass } from "@/ui/button";
import { Field, Input } from "@/ui/field";
import { DataTableFrame, PageHeader, SectionNav } from "@/ui/workspace";
import type { Route } from "next";
import styles from "../folios/_ui/finance.module.css";
import { requireStaff } from "../staff-context";

export const metadata: Metadata = { title: "Reportes" };

const READINESS_LABELS: Record<ReadinessState, string> = {
  clean: "Lista",
  dirty: "Por limpiar",
  unknown: "Desconocida",
  out_of_service: "Fuera de servicio",
};
const EXPORT_LABELS: Record<(typeof EXPORT_KINDS)[number], string> = {
  metricas: "Métricas (CSV)",
  reservas: "Reservas (CSV)",
  saldos: "Saldos (CSV)",
};
const CANCEL_KIND: Record<string, string> = {
  cancel: "Cancelación",
  hold_expired: "Retención vencida",
  no_show: "No se presentó",
  unknown: "Sin evento registrado",
};

function Help({ id }: { id: MetricId }) {
  return <span className="block text-xs text-stone-500">{getMetricDefinition(id).definition}</span>;
}

function Stat({ label, value, testId }: { label: string; value: string | number; testId: string }) {
  return (
    <div className={styles.stat}>
      <p className="text-xs text-stone-500">{label}</p>
      <p className="text-lg font-semibold tabular-nums" data-testid={testId}>
        {value}
      </p>
    </div>
  );
}

function Section({
  title,
  id,
  children,
}: {
  title: string;
  id: string;
  children: React.ReactNode;
}) {
  return (
    <section aria-labelledby={id} className={`${styles.section} space-y-3`} data-testid={id}>
      <h2 id={id} className="text-base font-semibold">
        {title}
      </h2>
      {children}
    </section>
  );
}

const TH = "px-3 py-2 text-left font-medium text-stone-600";
const TD = "px-3 py-2 tabular-nums";

export default async function ReportsPage({
  searchParams,
}: {
  searchParams: Promise<{ desde?: string; hasta?: string; fecha?: string }>;
}) {
  const { actor } = await requireStaff();
  if (!authorize(actor, "reports.owner")) {
    return (
      <div className="space-y-4">
        <PageHeader title="Reportes" />
        <Alert tone="error">
          Su rol no tiene acceso a los reportes del propietario en este hotel.
        </Alert>
      </div>
    );
  }
  const params = await searchParams;
  const today = localToday(actor.property.timezone);
  const fallback = defaultReportQuery(today);
  const hasInput = Boolean(params.desde || params.hasta || params.fecha);
  const parsed = hasInput
    ? parseReportQuery({
        desde: params.desde ?? fallback.from,
        hasta: params.hasta ?? addDays(fallback.to, -1),
        fecha: params.fecha ?? today,
      })
    : ({ status: "ok", data: fallback } as const);
  const query = parsed.status === "ok" ? parsed.data : fallback;
  const service = createReportingService(await createUserClient(), actor);
  const result = parsed.status === "ok" ? await service.getMetricReport(query) : parsed;
  const exportQuery = new URLSearchParams({
    desde: query.from,
    hasta: addDays(query.to, -1),
    fecha: query.on,
  });

  return (
    <div className={styles.workspace}>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <PageHeader
          title="Reportes"
          eyebrow={`GESTIÓN / ${actor.property.name}`}
          description={
            <p data-testid="report-range">
              {formatLocalDate(query.from)} al {formatLocalDate(addDays(query.to, -1))} · noches
              locales [desde, hasta] · zona horaria {actor.property.timezone}
            </p>
          }
        />
        <form method="get" className={styles.toolbar} aria-label="Filtros del reporte">
          <Field label="Desde" htmlFor="desde">
            <Input id="desde" name="desde" type="date" defaultValue={query.from} required />
          </Field>
          <Field label="Hasta (inclusive)" htmlFor="hasta">
            <Input
              id="hasta"
              name="hasta"
              type="date"
              defaultValue={addDays(query.to, -1)}
              required
            />
          </Field>
          <Field label="Fecha operativa" htmlFor="fecha">
            <Input id="fecha" name="fecha" type="date" defaultValue={query.on} required />
          </Field>
          <button type="submit" className={buttonClass("primary")}>
            Aplicar
          </button>
        </form>
      </div>

      <Alert title="Cobertura del reporte">
        Registros locales de PosadaOS. No incluye reservas ni importes del espejo Cloudbeds.
        {result.status === "ok" && result.data.inventorySource === "cloudbeds"
          ? " Modo acompañante: Cloudbeds es la fuente de inventario; estas cifras no representan la ocupación ni los ingresos completos del hotel."
          : " Verifique la cobertura y los precios faltantes antes de usar estas cifras."}
      </Alert>
      <SectionNav
        label="Secciones del reporte"
        items={[
          { href: "#report-occupancy" as Route, label: "Ocupación" },
          { href: "#report-revenue" as Route, label: "Ingresos" },
          { href: "#report-day" as Route, label: "Movimiento diario" },
          { href: "#report-cash" as Route, label: "Caja" },
          { href: "#report-balances" as Route, label: "Saldos actuales" },
        ]}
      />
      {parsed.status !== "ok" ? <Alert tone="error">{parsed.message}</Alert> : null}
      {result.status !== "ok" ? (
        <Alert tone="error" title="No se pudo generar el reporte">
          {result.message}
        </Alert>
      ) : (
        <>
          <nav aria-label="Exportaciones" className="flex flex-wrap gap-2">
            {EXPORT_KINDS.map((kind) => (
              <a
                key={kind}
                href={`/reportes/exportar?tipo=${kind}&${exportQuery.toString()}`}
                className={buttonClass("secondary")}
                download
              >
                Descargar {EXPORT_LABELS[kind]}
              </a>
            ))}
          </nav>
          <ReportBody report={result.data} />
        </>
      )}
    </div>
  );
}

function ReportBody({ report }: { report: MetricReport }) {
  const scales = new Map(Object.entries(report.scales));
  const money = (minor: string | null, currency: string) =>
    minor === null ? "sin dato" : formatMoney(minor, currency, scaleFor(currency, scales));
  const o = report.occupancy;
  const op = report.operational;
  return (
    <div className="space-y-8">
      <Section title="Ocupación" id="report-occupancy">
        <div className={styles.reportStats}>
          <Stat
            label="Ocupación"
            value={formatPercent(o.occupancyBasisPoints)}
            testId="occupancy"
          />
          <Stat label="Noches vendidas" value={o.soldRoomNights} testId="sold-nights" />
          <Stat
            label="Noches disponibles"
            value={o.availableRoomNights}
            testId="available-nights"
          />
          <Stat label="Noches bloqueadas" value={o.blockedRoomNights} testId="blocked-nights" />
          <Stat label="Habitaciones activas" value={o.activeRooms} testId="active-rooms" />
        </div>
        <p className="text-xs text-stone-500">
          {getMetricDefinition("occupancy").definition} Noches vendidas sin precio aceptado:{" "}
          <span data-testid="unpriced-nights">{report.unpricedRoomNights}</span>. Noches en reservas
          pendientes (no vendidas): {report.pendingRoomNights}.
        </p>
      </Section>

      <Section title="Ingresos de habitación por moneda" id="report-revenue">
        {report.revenue.length === 0 ? (
          <p className="text-sm text-stone-600">
            Sin noches vendidas con precio aceptado en el rango.
          </p>
        ) : (
          <div data-testid="revenue-table">
            <DataTableFrame caption="Registro de ingresos de habitación por moneda">
              <thead>
                <tr>
                  <th scope="col" className={TH}>
                    Moneda
                  </th>
                  <th scope="col" className={TH}>
                    Ingreso de habitación
                  </th>
                  <th scope="col" className={TH}>
                    Noches con precio
                  </th>
                  <th scope="col" className={TH}>
                    ADR
                  </th>
                  <th scope="col" className={TH}>
                    RevPAR
                  </th>
                </tr>
              </thead>
              <tbody>
                {report.revenue.map((r) => (
                  <tr
                    key={r.currency}
                    data-currency={r.currency}
                    className="border-t border-stone-100"
                  >
                    <td className={TD}>{r.currency}</td>
                    <td className={TD}>{money(r.roomRevenueMinor, r.currency)}</td>
                    <td className={TD}>{r.pricedRoomNights}</td>
                    <td className={TD}>{money(r.adrMinor, r.currency)}</td>
                    <td className={TD}>{money(r.revparMinor, r.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </DataTableFrame>
          </div>
        )}
        <Help id="room_revenue" />
        <Help id="revpar" />
      </Section>

      <Section title={`Movimiento del ${formatLocalDate(op.date)}`} id="report-day">
        <div className={styles.reportStats}>
          <Stat
            label="Llegadas (reservas / habitaciones)"
            value={`${op.arrivals.reservations} / ${op.arrivals.rooms}`}
            testId="arrivals"
          />
          <Stat
            label="Salidas (reservas / habitaciones)"
            value={`${op.departures.reservations} / ${op.departures.rooms}`}
            testId="departures"
          />
          <Stat
            label="En casa (reservas / habitaciones)"
            value={`${op.inHouse.reservations} / ${op.inHouse.rooms}`}
            testId="in-house"
          />
        </div>
        <div className="grid gap-3 md:grid-cols-3">
          {(
            [
              ["Llegadas", op.arrivals],
              ["Salidas", op.departures],
              ["En casa", op.inHouse],
            ] as const
          ).map(([label, m]) => (
            <div key={label} className="text-sm">
              <p className="font-medium">{label}</p>
              {m.items.length === 0 ? (
                <p className="text-stone-500">Ninguna.</p>
              ) : (
                <ul className="text-stone-700">
                  {m.items.map((i) => (
                    <li key={i.code}>
                      {i.code} · {STATUS_LABELS[i.status]} ·{" "}
                      {i.rooms.length ? i.rooms.join(", ") : "sin habitación asignada"}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ))}
        </div>
      </Section>

      <Section title="Habitaciones y tareas" id="report-housekeeping">
        <div className={styles.reportStats}>
          {(Object.keys(READINESS_LABELS) as ReadinessState[]).map((state) => (
            <Stat
              key={state}
              label={READINESS_LABELS[state]}
              value={op.housekeeping.counts[state]}
              testId={`readiness-${state}`}
            />
          ))}
        </div>
        <p className="text-sm text-stone-700" data-testid="open-tasks">
          Tareas abiertas: {op.openTasks.cleaning} de limpieza, {op.openTasks.maintenance} de
          mantenimiento; {op.openTasks.overdue} atrasadas.
        </p>
        <ul className="flex flex-wrap gap-2 text-xs">
          {op.housekeeping.rooms.map((r) => (
            <li
              key={r.roomId}
              className="rounded border border-stone-200 px-2 py-1"
              data-room={r.code}
            >
              {r.code}: {READINESS_LABELS[r.readiness]}
            </li>
          ))}
        </ul>
      </Section>

      <Section title="Reservas por origen" id="report-sources">
        <div data-testid="sources-table">
          <DataTableFrame caption="Registro de reservas por origen">
            <thead>
              <tr>
                <th scope="col" className={TH}>
                  Origen
                </th>
                <th scope="col" className={TH}>
                  Reservas vendidas
                </th>
                <th scope="col" className={TH}>
                  Noches vendidas
                </th>
                <th scope="col" className={TH}>
                  Ingreso de habitación
                </th>
                <th scope="col" className={TH}>
                  Canceladas
                </th>
                <th scope="col" className={TH}>
                  No-show
                </th>
              </tr>
            </thead>
            <tbody>
              {report.sources.map((s) => (
                <tr key={s.source} data-source={s.source} className="border-t border-stone-100">
                  <td className={TD}>{SOURCE_LABELS[s.source]}</td>
                  <td className={TD}>{s.reservations}</td>
                  <td className={TD}>{s.roomNights}</td>
                  <td className={TD}>
                    {s.revenue.length === 0
                      ? "—"
                      : s.revenue.map((r) => money(r.amountMinor, r.currency)).join(" · ")}
                  </td>
                  <td className={TD}>{s.cancelled}</td>
                  <td className={TD}>{s.noShow}</td>
                </tr>
              ))}
            </tbody>
          </DataTableFrame>
        </div>
      </Section>

      <Section title="Cancelaciones y no-show" id="report-cancellations">
        <p className="text-sm" data-testid="cancellation-summary">
          {report.cancellations.cancelled} canceladas ({report.cancellations.sameDay} el día de
          llegada, {report.cancellations.holdExpired} por retención vencida) ·{" "}
          {report.cancellations.noShow} no-show · {report.cancellations.lostRoomNights} noches
          perdidas
        </p>
        {report.cancellations.rows.length > 0 ? (
          <div>
            <DataTableFrame caption="Registro de cancelaciones y no-show">
              <thead>
                <tr>
                  <th scope="col" className={TH}>
                    Reserva
                  </th>
                  <th scope="col" className={TH}>
                    Origen
                  </th>
                  <th scope="col" className={TH}>
                    Llegada
                  </th>
                  <th scope="col" className={TH}>
                    Tipo
                  </th>
                  <th scope="col" className={TH}>
                    Fecha de cancelación
                  </th>
                  <th scope="col" className={TH}>
                    Noches
                  </th>
                </tr>
              </thead>
              <tbody>
                {report.cancellations.rows.map((r) => (
                  <tr key={r.reservationId} className="border-t border-stone-100">
                    <td className={TD}>{r.code}</td>
                    <td className={TD}>{SOURCE_LABELS[r.source]}</td>
                    <td className={TD}>{r.arrival}</td>
                    <td className={TD}>
                      {CANCEL_KIND[r.kind]}
                      {r.sameDay ? " · mismo día" : ""}
                    </td>
                    <td className={TD}>{r.cancelledOn ?? "—"}</td>
                    <td className={TD}>{r.roomNights}</td>
                  </tr>
                ))}
              </tbody>
            </DataTableFrame>
          </div>
        ) : null}
      </Section>

      <Section title="Caja y cargos por moneda (fecha de transacción)" id="report-cash">
        {report.cash.length === 0 ? (
          <p className="text-sm text-stone-600">Sin asientos de folio en el rango.</p>
        ) : (
          <div data-testid="cash-table">
            <DataTableFrame caption="Caja y cargos por moneda">
              <thead>
                <tr>
                  <th scope="col" className={TH}>
                    Moneda
                  </th>
                  <th scope="col" className={TH}>
                    Cargos
                  </th>
                  <th scope="col" className={TH}>
                    Impuestos
                  </th>
                  <th scope="col" className={TH}>
                    Ajustes
                  </th>
                  <th scope="col" className={TH}>
                    Cobros
                  </th>
                  <th scope="col" className={TH}>
                    Cobros revertidos
                  </th>
                  <th scope="col" className={TH}>
                    Reembolsos
                  </th>
                  <th scope="col" className={TH}>
                    Caja neta
                  </th>
                  <th scope="col" className={TH}>
                    Cargos de cancelación/no-show
                  </th>
                </tr>
              </thead>
              <tbody>
                {report.cash.map((r) => (
                  <tr
                    key={r.currency}
                    data-currency={r.currency}
                    className="border-t border-stone-100"
                  >
                    <td className={TD}>{r.currency}</td>
                    <td className={TD}>{money(r.chargesMinor, r.currency)}</td>
                    <td className={TD}>{money(r.taxesMinor, r.currency)}</td>
                    <td className={TD}>{money(r.adjustmentsMinor, r.currency)}</td>
                    <td className={TD}>{money(r.paymentsReceivedMinor, r.currency)}</td>
                    <td className={TD}>{money(r.paymentReversalsMinor, r.currency)}</td>
                    <td className={TD}>
                      {money(r.refundsMinor, r.currency)}
                      {r.refundReversalsMinor !== "0"
                        ? ` (revertidos ${money(r.refundReversalsMinor, r.currency)})`
                        : ""}
                    </td>
                    <td className={TD} data-testid={`net-${r.currency}`}>
                      {money(r.netReceiptsMinor, r.currency)}
                    </td>
                    <td className={TD}>{money(r.cancelledNoShowChargesMinor, r.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </DataTableFrame>
          </div>
        )}
        <Help id="cash_receipts" />
      </Section>

      <Section title="Saldos actuales de folio" id="report-balances">
        <ul className="text-sm" data-testid="balance-totals">
          {report.balances.byCurrency.map((b) => (
            <li key={b.currency} data-currency={b.currency}>
              {b.currency}: {money(b.balanceMinor, b.currency)} ({b.reservations} reservas)
            </li>
          ))}
          <li data-testid="unknown-balances">
            Saldo desconocido: {report.balances.unknown.length} reservas
            {report.balances.unknown.length
              ? ` (${report.balances.unknown.map((u) => u.code).join(", ")})`
              : ""}
          </li>
        </ul>
        <div data-testid="reservations-table">
          <DataTableFrame caption="Reservas y saldos actuales">
            <thead>
              <tr>
                <th scope="col" className={TH}>
                  Reserva
                </th>
                <th scope="col" className={TH}>
                  Estado
                </th>
                <th scope="col" className={TH}>
                  Origen
                </th>
                <th scope="col" className={TH}>
                  Estadía
                </th>
                <th scope="col" className={TH}>
                  Noches en rango
                </th>
                <th scope="col" className={TH}>
                  Saldo
                </th>
              </tr>
            </thead>
            <tbody>
              {report.reservations.map((r) => (
                <tr key={r.reservationId} data-code={r.code} className="border-t border-stone-100">
                  <td className={TD}>{r.code}</td>
                  <td className={TD}>{STATUS_LABELS[r.status]}</td>
                  <td className={TD}>{SOURCE_LABELS[r.source]}</td>
                  <td className={TD}>
                    {r.arrival} → {r.departure} · {r.rooms} hab.
                  </td>
                  <td className={TD}>{r.roomNightsInRange}</td>
                  <td className={TD} data-testid="balance">
                    {r.balance.state === "unknown"
                      ? "desconocido"
                      : r.balance.folios.map((f) => money(f.amountMinor, f.currency)).join(" · ")}
                  </td>
                </tr>
              ))}
            </tbody>
          </DataTableFrame>
        </div>
        <Help id="folio_balances" />
      </Section>
    </div>
  );
}
