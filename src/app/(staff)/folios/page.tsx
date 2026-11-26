import type { Metadata } from "next";
import Link from "next/link";
import { STATUS_LABELS } from "@/contracts/reservations";
import { Alert } from "@/ui/alert";
import { buttonClass } from "@/ui/button";
import { Input } from "@/ui/field";
import { requireFinanceStaff } from "./_lib/services";
import { formatFinanceMoney } from "@/modules/finance";
import { DataTableFrame, PageHeader, StateLabel } from "@/ui/workspace";
import styles from "./_ui/finance.module.css";

export const metadata: Metadata = { title: "Folios" };
export default async function FoliosPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  const { reservations, actor, finance } = await requireFinanceStaff();
  const { q = "" } = await searchParams;
  const result = await reservations.searchReservations({ query: q, limit: 25 });
  const currencies = await finance.listCurrencies();
  const scales = new Map((currencies ?? []).map((c) => [c.currency, c.scale]));
  const summaries = new Map(
    result.status === "ok"
      ? await Promise.all(
          result.data.reservations.map(
            async (r) => [r.id, await finance.getReservationFinancialSummary(r.id)] as const,
          ),
        )
      : [],
  );
  return (
    <div className={styles.workspace}>
      <PageHeader
        title="Folios y saldos"
        eyebrow={`COBROS Y SALDOS / ${actor.property.name}`}
        description="Folio · cuenta de la reserva. Cada moneda conserva su propio saldo."
        actions={
          <Link href="/reservas" className={buttonClass("secondary")}>
            Ver reservas
          </Link>
        }
      />
      <form
        method="get"
        role="search"
        aria-label="Buscar folios por reserva"
        className={styles.toolbar}
      >
        <label className="text-sm">
          <span className="mb-1 block font-medium">Código, nombre, correo o teléfono</span>
          <Input name="q" defaultValue={q} maxLength={200} className="w-full sm:w-80" />
        </label>
        <button className={buttonClass("secondary")} type="submit">
          Buscar cuenta
        </button>
      </form>
      {result.status !== "ok" ? (
        <Alert tone="error" title="No se pudieron consultar las cuentas">
          {result.message}
        </Alert>
      ) : (
        <>
          <DataTableFrame
            className={styles.accounts}
            caption="Cuentas de reservas · saldos por moneda"
            state={
              result.data.reservations.length === 0 ? (
                <p>No se encontraron reservas. Pruebe otro nombre o código.</p>
              ) : undefined
            }
          >
            <thead className="text-left text-xs text-stone-500">
              <tr>
                <th scope="col" className="px-5 py-3">
                  Huésped / reserva
                </th>
                <th scope="col" className="px-5 py-3">
                  Saldo por moneda
                </th>
                <th scope="col" className="px-5 py-3">
                  Estado
                </th>
                <th scope="col" className="px-5 py-3">
                  Cuenta
                </th>
              </tr>
            </thead>
            <tbody>
              {result.data.reservations.map((r) => {
                const summary = summaries.get(r.id);
                return (
                  <tr key={r.id} className="border-t border-stone-100">
                    <td data-label="Huésped / reserva" className="px-5 py-3">
                      <div>
                        <span className={styles.identity}>{r.guest.fullName}</span>
                        <span className={styles.secondary}>{r.code}</span>
                        <span className={styles.secondary}>
                          {r.items.map((item) => `${item.arrival} → ${item.departure}`).join(" · ")}
                        </span>
                      </div>
                    </td>
                    <td data-label="Saldo por moneda" className="px-5 py-3">
                      <div>
                        {summary?.status !== "ok" ? (
                          <>
                            <StateLabel tone="attention">Saldo desconocido</StateLabel>
                            <span className={styles.secondary}>
                              {summary?.message ?? "Lectura no disponible"}
                            </span>
                          </>
                        ) : summary.data.folios.length === 0 ? (
                          <StateLabel>Sin folio · saldo desconocido</StateLabel>
                        ) : (
                          <>
                            {summary.data.folios.map((f) => (
                              <p key={f.folioId} className={styles.money}>
                                {scales.has(f.currency)
                                  ? formatFinanceMoney(
                                      f.balanceMinor,
                                      f.currency,
                                      scales.get(f.currency),
                                    )
                                  : `${f.balanceMinor} unidades menores · ${f.currency} (escala no disponible)`}
                              </p>
                            ))}
                            {summary.data.unreconciled ? (
                              <StateLabel tone="attention">
                                Sin conciliar · saldo provisional
                              </StateLabel>
                            ) : null}
                          </>
                        )}
                      </div>
                    </td>
                    <td data-label="Estado" className="px-5 py-3">
                      {STATUS_LABELS[r.status]}
                    </td>
                    <td data-label="Cuenta" className="px-5 py-3">
                      <Link
                        href={`/folios/reserva/${r.id}`}
                        className="text-brand-700 underline"
                        aria-label={`Ver cuenta de reserva → ${r.code}`}
                      >
                        Ver cuenta de reserva →
                      </Link>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </DataTableFrame>
          {result.data.hasMore ? (
            <p className="text-sm text-stone-600">
              Hay más resultados. Refine la búsqueda para verlos.
            </p>
          ) : null}
        </>
      )}
      <p className="max-w-3xl text-xs text-stone-600">
        Los movimientos manuales registran hechos revisados por el personal. Los cobros y reembolsos
        a través de un proveedor requieren una integración disponible y verificada.
      </p>
    </div>
  );
}
