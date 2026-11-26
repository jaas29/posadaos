import type { Metadata } from "next";
import Link from "next/link";
import { authorize } from "@/modules/access";
import { CHARGE_POLICY_LABELS, KIND_LABELS, PRICING_LABELS } from "@/modules/experiences";
import { Alert } from "@/ui/alert";
import { DataTableFrame, PageHeader, StateLabel } from "@/ui/workspace";
import styles from "../experiences.module.css";
import { Input } from "@/ui/field";
import { buttonClass } from "@/ui/button";
import { minorToMajorText, money } from "../_lib/format";
import { ExperienceError } from "../_lib/presentation";
import { ItemForm, SupplierForm } from "../_lib/forms";
import { requireExperienceStaff } from "../_lib/services";

export const metadata: Metadata = { title: "Catálogo de experiencias" };

const OUTCOMES: Record<string, string> = {
  proveedor: "Proveedor agregado.",
  servicio: "Servicio agregado al catálogo.",
  actualizado: "Servicio actualizado. Las solicitudes existentes conservan su precio.",
};

export default async function CatalogPage({
  searchParams,
}: {
  searchParams: Promise<{ resultado?: string; q?: string }>;
}) {
  const { experiences, finance, actor } = await requireExperienceStaff();
  const { resultado, q = "" } = await searchParams;
  const [suppliers, catalog, currencies] = await Promise.all([
    experiences.listSuppliers(),
    experiences.listCatalog(),
    finance.listCurrencies(),
  ]);
  if (suppliers.status !== "ok")
    return <ExperienceError title="Catálogo no disponible" message={suppliers.message} />;
  if (catalog.status !== "ok")
    return <ExperienceError title="Catálogo no disponible" message={catalog.message} />;
  const canConfigure = authorize(actor, "property.configure");
  const scales = new Map((currencies ?? []).map((c) => [c.currency, c.scale]));
  const activeSuppliers = suppliers.data.filter((s) => s.active);
  const query = q.trim().toLocaleLowerCase("es");
  const visibleCatalog = catalog.data.filter((item) =>
    `${item.name} ${item.supplierName} ${KIND_LABELS[item.kind]}`
      .toLocaleLowerCase("es")
      .includes(query),
  );
  return (
    <div className={`${styles.workspace} space-y-6`}>
      <PageHeader
        title="Catálogo de tours y traslados"
        eyebrow={actor.property.name}
        description="Precios en la moneda indicada. El cupo es el límite que el hotel solicita por salida, no la disponibilidad del proveedor."
        back={{ href: "/experiencias", label: "Experiencias" }}
        actions={
          <Link href="/experiencias" className={buttonClass("secondary")}>
            Ver solicitudes
          </Link>
        }
      />
      {resultado && OUTCOMES[resultado] ? (
        <Alert tone="success">{OUTCOMES[resultado]}</Alert>
      ) : null}
      {!canConfigure ? (
        <Alert>Solo un propietario/a puede modificar el catálogo. Usted puede consultarlo.</Alert>
      ) : null}

      <form
        method="get"
        role="search"
        aria-label="Buscar servicios del catálogo"
        className="flex flex-wrap items-end gap-3 border-y border-stone-200 py-4"
      >
        <label className="min-w-0 text-sm">
          <span className="mb-2 block font-medium">Servicio o proveedor</span>
          <Input name="q" defaultValue={q} maxLength={200} className="w-full sm:w-80" />
        </label>
        <button type="submit" className={buttonClass("secondary")}>
          Buscar servicios
        </button>
      </form>
      <div data-testid="catalog">
        <DataTableFrame
          className={styles.register}
          caption={`Servicios del catálogo · ${visibleCatalog.length} registros`}
          state={
            visibleCatalog.length === 0 ? <p>No hay servicios para esta búsqueda.</p> : undefined
          }
        >
          <thead className="text-left text-xs text-stone-500">
            <tr>
              <th scope="col" className="px-4 py-3">
                Servicio
              </th>
              <th scope="col" className="px-4 py-3">
                Proveedor
              </th>
              <th scope="col" className="px-4 py-3">
                Precio
              </th>
              <th scope="col" className="px-4 py-3">
                Costo proveedor / comisión
              </th>
              <th scope="col" className="px-4 py-3">
                Cupo
              </th>
              <th scope="col" className="px-4 py-3">
                Recogida
              </th>
              <th scope="col" className="px-4 py-3">
                Cargo al folio
              </th>
            </tr>
          </thead>
          <tbody>
            {visibleCatalog.map((i) => (
              <tr key={i.id} className="border-t border-stone-100 align-top">
                <td className="px-4 py-3" data-label="Servicio">
                  <span className="font-medium">{i.name}</span>{" "}
                  {i.active ? null : <StateLabel>Inactivo</StateLabel>}
                  <span className="block text-xs text-stone-500">
                    {KIND_LABELS[i.kind]}
                    {i.durationMinutes ? ` · ${i.durationMinutes} min` : ""}
                  </span>
                </td>
                <td className="px-4 py-3" data-label="Proveedor">
                  {i.supplierName}
                </td>
                <td className="px-4 py-3" data-label="Venta">
                  {money(i.priceMinor, i.currency, scales)} {PRICING_LABELS[i.pricingUnit]}
                </td>
                <td className="px-4 py-3" data-label="Costo / comisión">
                  {i.supplierCostMinor !== null ? (
                    <span className="block">
                      Costo: {money(i.supplierCostMinor, i.currency, scales)}
                    </span>
                  ) : null}
                  {i.supplierCostMinor !== null
                    ? money(
                        (BigInt(i.priceMinor) - BigInt(i.supplierCostMinor)).toString(),
                        i.currency,
                        scales,
                      )
                    : "Desconocida · costo sin registrar"}
                </td>
                <td className="px-4 py-3" data-label="Cupo del hotel">
                  {i.capacity}
                </td>
                <td className="px-4 py-3" data-label="Recogida">
                  {i.defaultPickup ?? "Por confirmar"}
                  {i.pickupNotes ? (
                    <span className="block text-xs text-stone-500">{i.pickupNotes}</span>
                  ) : null}
                </td>
                <td className="px-4 py-3 text-xs" data-label="Cargo al folio">
                  {CHARGE_POLICY_LABELS[i.chargePolicy]}
                </td>
              </tr>
            ))}
          </tbody>
        </DataTableFrame>
      </div>

      <section className={styles.section}>
        <h2 className="mb-2 font-semibold">Proveedores</h2>
        <ul className="mb-4 divide-y divide-stone-200 text-sm">
          {suppliers.data.map((s) => (
            <li key={s.id} className="flex flex-wrap gap-x-4 gap-y-2 py-3">
              <span className="font-medium">{s.name}</span>
              {!s.active ? <StateLabel>Inactivo</StateLabel> : null}
              {s.phone ? ` · ${s.phone}` : ""}
              {s.email ? ` · ${s.email}` : ""}
            </li>
          ))}
        </ul>
        <p className="mb-3 text-xs text-stone-500">
          PosadaOS no contacta a los proveedores: el personal coordina por su cuenta y registra la
          confirmación.
        </p>
        {canConfigure ? <SupplierForm idempotencyKey={crypto.randomUUID()} /> : null}
      </section>

      {canConfigure ? (
        <>
          <section className={styles.section}>
            <h2 className="mb-3 font-semibold">Agregar servicio</h2>
            {activeSuppliers.length === 0 ? (
              <Alert>Agregue primero un proveedor.</Alert>
            ) : (
              <ItemForm
                idempotencyKey={crypto.randomUUID()}
                suppliers={activeSuppliers}
                currencies={(currencies ?? []).map((c) => c.currency)}
              />
            )}
          </section>
          <section className="space-y-3">
            <h2 className="font-semibold">Editar servicios</h2>
            {catalog.data.map((i) => (
              <details key={i.id} className="border-t border-stone-200 py-5">
                <summary className="cursor-pointer text-sm font-medium">{i.name}</summary>
                <div className="mt-3">
                  <ItemForm
                    idempotencyKey={crypto.randomUUID()}
                    suppliers={suppliers.data}
                    currencies={(currencies ?? []).map((c) => c.currency)}
                    defaults={{
                      itemId: i.id,
                      revision: i.revision,
                      supplierId: i.supplierId,
                      kind: i.kind,
                      name: i.name,
                      description: i.description,
                      price: minorToMajorText(i.priceMinor, scales.get(i.currency) ?? 2),
                      currency: i.currency,
                      pricingUnit: i.pricingUnit,
                      supplierCost:
                        i.supplierCostMinor === null
                          ? ""
                          : minorToMajorText(i.supplierCostMinor, scales.get(i.currency) ?? 2),
                      capacity: i.capacity,
                      durationMinutes: i.durationMinutes,
                      defaultPickup: i.defaultPickup,
                      pickupNotes: i.pickupNotes,
                      chargePolicy: i.chargePolicy,
                      active: i.active,
                    }}
                  />
                </div>
              </details>
            ))}
          </section>
        </>
      ) : null}
    </div>
  );
}
