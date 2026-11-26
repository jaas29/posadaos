import type { Metadata, Route } from "next";
import Link from "next/link";
import { formatLocalDate } from "@/contracts/dates";
import { STATUS_LABELS } from "@/contracts/reservations";
import { formatFinanceMoney } from "@/modules/finance";
import type { PlannedRow } from "@/modules/migration";
import { DataTableFrame, PageHeader, SectionNav } from "@/ui/workspace";
import { ImportCounts, ImportSteps, reviewPriority, styles } from "../_lib/workspace";
import { Alert } from "@/ui/alert";
import { Badge } from "@/ui/badge";
import { Button, buttonClass } from "@/ui/button";
import { Field, Select } from "@/ui/field";
import { ApplyForm } from "../_lib/forms";
import { NotAllowed } from "../_lib/not-allowed";
import {
  FINANCIAL_LABELS,
  OUTCOME_LABELS,
  OUTCOME_TONES,
  categoryMapFrom,
  requireImportStaff,
} from "../_lib/services";

export const metadata: Metadata = { title: "Vista previa de importación" };

type Search = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

function amount(
  text: string | null,
  minor: string | null | undefined,
  currency: { currency: string; scale: number } | null,
) {
  if (text === null) return "No reportado";
  if (currency && minor !== undefined && minor !== null) {
    return formatFinanceMoney(minor, currency.currency, currency.scale);
  }
  return `${text} (${currency ? `${currency.currency} · texto de origen` : "sin moneda"})`;
}

function RowLine({
  p,
  currency,
}: {
  p: PlannedRow;
  currency: { currency: string; scale: number } | null;
}) {
  const r = p.row;
  return (
    <tr
      className="border-t border-stone-100 align-top"
      data-testid="preview-row"
      data-source-id={r.sourceId ?? ""}
      data-outcome={p.outcome}
    >
      <td>
        <strong>Fila {r.rowNumber}</strong>
        <p className="mt-1">{r.sourceId ?? "Sin referencia"}</p>
      </td>
      <td>
        <p className="font-semibold">{r.fullName ?? "Sin nombre reportado"}</p>
        <p className="mt-1 text-xs text-stone-600">
          {[r.email, r.phone].filter(Boolean).join(" · ")}
        </p>
        <p className="mt-2 text-xs">
          {r.statusLabel ?? "Estado desconocido"} →{" "}
          {r.status ? STATUS_LABELS[r.status] : "Sin mapeo"}
        </p>
      </td>
      <td>
        {r.arrival && r.departure ? (
          <>
            <p>{formatLocalDate(r.arrival)} →</p>
            <p>{formatLocalDate(r.departure)}</p>
            <p className="mt-1 text-xs">{r.nights ?? "?"} noche(s)</p>
          </>
        ) : (
          <p>
            {r.text.arrival ?? "—"} → {r.text.departure ?? "—"}
          </p>
        )}
        <p className="mt-2 text-xs">
          {r.adults ?? "?"} ad. · {r.children ?? "?"} niñ.
        </p>
        <p className="mt-2 text-xs text-stone-600">{r.category ?? "Categoría desconocida"}</p>
        {p.booking ? (
          <ul className="text-xs" data-testid="row-rooms">
            {p.booking.items.map((item, i) => (
              <li key={i}>
                {item.roomCode
                  ? `Habitación ${item.roomCode} · ${item.roomTypeName} · ${item.adults} ad. · ${item.children} niñ.`
                  : `${item.roomTypeName} (sin habitación física)`}
              </li>
            ))}
            {p.booking.autoSplit ? (
              <li className="text-stone-600">Ocupación repartida automáticamente</li>
            ) : null}
          </ul>
        ) : (
          <p className="text-xs">Sin asignar</p>
        )}
        {r.text.rooms ? (
          <p className="text-xs text-stone-600">Habitación de origen: {r.text.rooms}</p>
        ) : null}
      </td>
      <td className="tabular-nums">
        <p>Total: {amount(r.text.total, p.summary?.totalMinor, currency)}</p>
        <p>Pagado: {amount(r.text.paid, p.summary?.paidMinor, currency)}</p>
        <p className="font-medium">
          Saldo: {amount(r.text.balance, p.summary?.reportedBalanceMinor, currency)}
        </p>
        <p className="mt-2 text-xs text-stone-600">{FINANCIAL_LABELS[p.financial]}</p>
      </td>
      <td className="px-3 py-2">
        <Badge className={OUTCOME_TONES[p.outcome]}>{OUTCOME_LABELS[p.outcome]}</Badge>
        {p.outcome === "update" ? (
          p.diff.length > 0 ? (
            <ul className="mt-1 space-y-0.5 text-xs" data-testid="row-diff">
              {p.diff.map((c) => (
                <li key={c.field} data-field={c.field}>
                  <span className="font-medium">{c.label}:</span> {c.before} →{" "}
                  <strong>{c.after}</strong>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1 text-xs text-stone-600" data-testid="row-diff">
              Solo cambian datos de origen sin efecto visible (notas o etiquetas).
            </p>
          )
        ) : null}
        {p.reasons.length > 0 ? (
          <ul
            className="mt-1 list-disc space-y-0.5 pl-4 text-xs text-stone-700"
            data-testid="row-reasons"
          >
            {p.reasons.map((reason, i) => (
              <li key={i} data-code={reason.code}>
                {reason.message}
              </li>
            ))}
          </ul>
        ) : null}
        {r.warnings.length > 0 ? (
          <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs text-amber-800">
            {r.warnings.map((w, i) => (
              <li key={i}>{w.message}</li>
            ))}
          </ul>
        ) : null}
      </td>
    </tr>
  );
}

export default async function ImportPreviewPage({
  searchParams,
}: {
  searchParams: Promise<Search>;
}) {
  const search = await searchParams;
  const { allowed, imports } = await requireImportStaff();
  if (!allowed) return <NotAllowed />;
  const token = first(search.token) ?? "";
  const currencyCode = first(search.moneda) || null;
  const categoryMap = categoryMapFrom(
    Object.entries(search).map(([k, v]) => [k, first(v)] as [string, unknown]),
  );
  const preview = await imports.preview(token, { currency: currencyCode, categoryMap });

  if (preview.status !== "ok") {
    return (
      <div className="max-w-xl space-y-4">
        <PageHeader
          title="Vista previa de importación"
          description="No hay una vista previa disponible para este archivo."
        />
        <Alert tone="error" title="No se pudo generar la vista previa">
          {preview.message}
        </Alert>
        <Link href={"/importar" as Route} className={buttonClass("secondary")}>
          Volver a importar
        </Link>
      </div>
    );
  }

  const { plan, currencies, roomTypes, fileName, extraHeaders } = preview.data;
  const { counts } = plan;
  const importable = counts.new + counts.alreadyImported + counts.updates;

  return (
    <div className={styles.workspace}>
      <PageHeader
        title="Vista previa de importación"
        eyebrow="DATOS DE CLOUDBEDS / REVISAR"
        description={
          <>
            Archivo <strong>{fileName}</strong>. Nada se ha guardado todavía.
            <p className="mt-1 text-xs" data-testid="preview-data-date">
              {plan.latestBookedOn
                ? `Datos hasta al menos el ${formatLocalDate(plan.latestBookedOn)} (última fecha de reserva del archivo)`
                : "Fecha de exportación: desconocida"}{" "}
              · Cobertura no verificada: las reservas ausentes del archivo no se modifican.
            </p>
          </>
        }
        actions={
          <Link href={"/importar" as Route} className={buttonClass("secondary")}>
            Volver al archivo
          </Link>
        }
      />
      <ImportSteps current={2} />
      <div data-testid="preview-counts">
        <ImportCounts
          items={[
            ["Filas", counts.rows, "count-rows"],
            ["Nuevas", counts.new, "count-new"],
            ["Ya importadas", counts.alreadyImported, "count-existing"],
            ["Se actualizarán", counts.updates, "count-updates"],
            ["Duplicadas", counts.duplicates, "count-duplicates"],
            ["En cuarentena", counts.quarantined, "count-quarantined"],
            ["Resúmenes a registrar", counts.financialReady, "count-financial"],
            ["Pendientes de moneda", counts.financialPendingCurrency, "count-pending-currency"],
            ["Con habitación física", counts.withRooms, "count-with-rooms"],
          ]}
        />
      </div>
      <SectionNav
        label="Revisión del archivo"
        items={[
          { href: "#filas" as Route, label: "Registros y excepciones" },
          { href: "#mapeo" as Route, label: "Moneda y categorías" },
          { href: "#aplicar" as Route, label: "Revisión final" },
        ]}
      />
      {!plan.currency ? (
        <div data-testid="currency-guard">
          <Alert tone="error" title="Moneda sin confirmar">
            El reporte no indica la moneda de los montos. Mientras no la confirme, no se registrará
            ningún monto (total, pagado ni saldo). Las reservas sí pueden importarse.
          </Alert>
        </div>
      ) : (
        <Alert
          tone="info"
          title={`Totales en ${plan.currency.currency} (filas con montos a registrar)`}
        >
          <span data-testid="currency-totals">
            Total general{" "}
            {formatFinanceMoney(
              plan.totals!.totalMinor,
              plan.currency.currency,
              plan.currency.scale,
            )}{" "}
            · Pagado{" "}
            {formatFinanceMoney(
              plan.totals!.paidMinor,
              plan.currency.currency,
              plan.currency.scale,
            )}{" "}
            · Saldo reportado{" "}
            {formatFinanceMoney(
              plan.totals!.reportedBalanceMinor,
              plan.currency.currency,
              plan.currency.scale,
            )}{" "}
            ({plan.totals!.rows} filas). Son evidencia de origen: no crean cargos ni pagos; cada
            saldo se concilia por separado.
          </span>
        </Alert>
      )}

      <section id="filas" data-testid="preview-rows">
        <h2 className="mb-2">Registros y excepciones</h2>

        <DataTableFrame
          caption={`Vista previa · ${fileName} · ${counts.rows} filas · Actualizaciones, cuarentena y duplicadas primero`}
          className={styles.reviewTable}
        >
          <thead className="bg-stone-50 text-left text-xs text-stone-600">
            <tr>
              <th scope="col">Fila / referencia</th>
              <th scope="col">Huésped / estado</th>
              <th scope="col">Estadía / tipo</th>
              <th scope="col">Montos de origen</th>
              <th scope="col">Revisión</th>
            </tr>
          </thead>
          <tbody>
            {[...plan.rows]
              .sort((a, b) => reviewPriority(a.outcome) - reviewPriority(b.outcome))
              .map((p) => (
                <RowLine key={p.row.rowNumber} p={p} currency={plan.currency} />
              ))}
          </tbody>
        </DataTableFrame>
      </section>

      <form method="get" id="mapeo" className={styles.surface} aria-label="Opciones de importación">
        <h2 className="mb-4">Moneda y categorías</h2>
        <div className={styles.mapping}>
          <input type="hidden" name="token" value={preview.data.token} />
          <div className="max-w-xs">
            <Field
              label="Moneda de los montos del archivo"
              htmlFor="moneda"
              hint="Confírmela explícitamente; no se deduce de la pantalla de cobro."
            >
              <Select id="moneda" name="moneda" defaultValue={plan.currency?.currency ?? ""}>
                <option value="">Sin confirmar</option>
                {currencies.map((c) => (
                  <option key={c.currency} value={c.currency}>
                    {c.currency}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          <div>
            <p className="text-sm font-medium text-stone-700">
              Categorías de habitación del archivo
            </p>
            <p className="text-xs text-stone-500">
              Asigne cada categoría simple a un tipo de habitación. Las categorías combinadas o con
              cantidades quedan en cuarentena: no se asignan unidades sin evidencia adicional.
            </p>
            <div className="mt-4 space-y-4">
              {plan.categories.map((c) => (
                <div key={c.key} className="space-y-2 border-t border-stone-200 pt-3">
                  <p className="text-sm font-medium">
                    {c.label} <span className="text-xs text-stone-500">({c.rows} fila(s))</span>
                  </p>
                  <div>
                    {c.resolution.kind === "combined" ? (
                      <span className="text-xs text-red-800">Combinada: cuarentena</span>
                    ) : (
                      <Select
                        aria-label={`Tipo para ${c.label}`}
                        name={`cat:${c.key}`}
                        defaultValue={c.resolution.kind === "mapped" ? c.resolution.roomTypeId : ""}
                        className="w-full"
                      >
                        <option value="">Sin asignar (cuarentena)</option>
                        {roomTypes.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.name}
                          </option>
                        ))}
                      </Select>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
        <Button type="submit" variant="secondary" className="mt-4">
          Actualizar vista previa
        </Button>
      </form>

      <Alert tone="info" title="Información que este reporte no contiene">
        Desglose de tarifa por noche e impuestos, transacciones detalladas, referencias de
        confirmación de OTA, notas y mensajes.{" "}
        {counts.withRooms > 0
          ? "Las reservas con habitación de origen se colocan en esa habitación; las demás, por tipo de habitación."
          : "Sin columna de habitación, las reservas se importan por tipo de habitación, sin habitación asignada."}{" "}
        Los estados son históricos (no se registran entradas, salidas ni cobros de hoy).
        {extraHeaders.length > 0
          ? ` Columnas adicionales ignoradas: ${extraHeaders.join(", ")}.`
          : ""}
      </Alert>

      <section id="aplicar" className={styles.surface}>
        <h2 className="mb-3">Aplicar los datos revisados</h2>
        <p className="mb-4 text-sm text-stone-600">
          {counts.updates > 0
            ? `Se actualizarán ${counts.updates} reserva(s) importadas antes: Cloudbeds prevalece en estado, fechas, habitaciones, huéspedes y contacto; las notas del personal, tareas, folios y mensajes se conservan. `
            : ""}
          Las reservas que no aparecen en este archivo no se cancelan ni se modifican. Un fallo de
          aplicación revierte la transacción; revise el resultado real antes de continuar.
        </p>
        <ApplyForm
          token={preview.data.token}
          currency={plan.currency?.currency ?? null}
          categoryMap={Object.fromEntries(
            plan.categories
              .filter((c) => c.resolution.kind !== "combined")
              .map((c) => [c.key, c.resolution.kind === "mapped" ? c.resolution.roomTypeId : ""]),
          )}
          idempotencyKey={crypto.randomUUID()}
          importable={importable}
          pendingCurrency={counts.financialPendingCurrency}
          latestBookedOn={plan.latestBookedOn}
        />
      </section>
    </div>
  );
}
