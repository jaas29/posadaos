import type { Metadata, Route } from "next";
import Link from "next/link";
import {
  addDays,
  formatLocalDate,
  isLocalDate,
  localToday,
  type LocalDate,
} from "@/contracts/dates";
import {
  formatMinor,
  minorToDecimal,
  type NightRule,
  type RateChangeEvent,
  type RatePlan,
} from "@/modules/rates";
import { Alert } from "@/ui/alert";
import { Badge } from "@/ui/badge";
import { buttonClass } from "@/ui/button";
import { Input, Select } from "@/ui/field";
import { DataTableFrame, PageHeader, SectionNav } from "@/ui/workspace";
import styles from "../folios/_ui/finance.module.css";
import { getRateContext } from "./_lib/context";
import { PlanForm, type PlanFormDefaults } from "./plan-form";
import { QuoteForm } from "./quote-form";
import { RateChangeForm } from "./rate-change-form";

export const metadata: Metadata = { title: "Tarifas" };

const GRID_NIGHTS = 14;

const CALC_LABELS: Record<string, string> = {
  percent_of_room: "% por noche",
  fixed_per_night: "fijo por noche",
  fixed_per_person_night: "fijo por persona y noche",
  fixed_per_stay: "fijo por estadía",
};

function chargeSummary(plan: RatePlan) {
  return plan.charges.map((charge) => {
    const calc = charge.calculation;
    const amount =
      calc.type === "percent_of_room"
        ? `${(calc.basisPoints / 100).toLocaleString("es-CR", { maximumFractionDigits: 2 })} %`
        : formatMinor(calc.amountMinor, plan.currency);
    return `${charge.label}: ${amount} (${CALC_LABELS[calc.type]}, ${charge.included ? "incluido" : "se agrega"})`;
  });
}

function planDefaults(plan: RatePlan | undefined, currency: string): PlanFormDefaults {
  if (!plan) {
    return {
      code: "",
      name: "",
      currency,
      chargesStatus: "pending",
      stayLengthBasis: "arrival_night",
      charges: [],
    };
  }
  return {
    ratePlanId: plan.id,
    revision: plan.revision,
    code: plan.code,
    name: plan.name,
    currency: plan.currency,
    chargesStatus: plan.chargesStatus,
    stayLengthBasis: plan.stayLengthBasis,
    charges: plan.charges.map((charge) => ({
      code: charge.code,
      label: charge.label,
      kind: charge.kind,
      included: charge.included,
      calculation: charge.calculation.type,
      value:
        charge.calculation.type === "percent_of_room"
          ? String(charge.calculation.basisPoints / 100)
          : minorToDecimal(charge.calculation.amountMinor, plan.currency),
    })),
  };
}

function RestrictionBadges({ rule }: { rule: NightRule }) {
  const items = [
    rule.stopSell ? "Cerrado" : null,
    rule.closedToArrival ? "Sin llegada" : null,
    rule.closedToDeparture ? "Sin salida" : null,
    rule.minStay ? `Mín ${rule.minStay}` : null,
    rule.maxStay ? `Máx ${rule.maxStay}` : null,
    rule.maxOccupancy ? `Ocup ${rule.maxOccupancy}` : null,
  ].filter(Boolean);
  return (
    <div className="flex flex-col gap-0.5">
      {items.map((item) => (
        <span key={item} className="rounded bg-stone-100 px-1 text-[11px] text-stone-700">
          {item}
        </span>
      ))}
    </div>
  );
}

export default async function RatesPage({
  searchParams,
}: {
  searchParams: Promise<{ plan?: string; tipo?: string; desde?: string; nuevo?: string }>;
}) {
  const { actor, roomTypes, service } = await getRateContext();
  const params = await searchParams;
  const canManage = actor.permissions.has("rates.manage");
  const today = localToday(actor.property.timezone);
  const from: LocalDate = params.desde && isLocalDate(params.desde) ? params.desde : today;
  const to = addDays(from, GRID_NIGHTS);
  const plans = await service.listPlans();

  const header = (
    <PageHeader
      title="Tarifas y restricciones"
      eyebrow={`GESTIÓN / ${actor.property.name}`}
      description={
        <>
          Tarifas por noche local · {actor.property.timezone}. Cada plan mantiene su moneda; los
          cambios se guardan expresamente.
        </>
      }
      actions={
        <div className="flex flex-wrap gap-2">
          {service.mode === "fixture" ? (
            <Badge className="border-amber-300 bg-amber-50 text-amber-900">
              Modo demostración: tarifas ficticias en memoria, no guardadas
            </Badge>
          ) : null}
          {service.mode === "database" && actor.property.isFixture ? (
            <Badge className="border-amber-300 bg-amber-50 text-amber-900">Datos ficticios</Badge>
          ) : null}
          <Badge>Sin publicación a canales</Badge>
        </div>
      }
    />
  );

  if (plans.status !== "ok") {
    return (
      <div className="space-y-4">
        {header}
        <Alert
          tone="error"
          title={plans.status === "provider_pending" ? "Tarifas pendientes" : "No disponible"}
        >
          {plans.message}
        </Alert>
      </div>
    );
  }

  const plan = plans.data.find((p) => p.id === params.plan) ?? plans.data[0];
  const roomType = roomTypes.find((t) => t.id === params.tipo) ?? roomTypes[0];
  const grid =
    plan && roomType
      ? await service.getGrid({ ratePlanId: plan.id, roomTypeId: roomType.id, from, to })
      : null;
  const history = plan && canManage ? await service.listChanges(plan.id, 10) : null;
  const byDate = new Map(
    (grid?.status === "ok" ? grid.data.nights : []).map((rule) => [rule.date, rule]),
  );
  const nights = Array.from({ length: GRID_NIGHTS }, (_, i) => addDays(from, i));
  const query = (extra: Record<string, string>): Route =>
    `/tarifas?${new URLSearchParams({ ...(plan ? { plan: plan.id } : {}), ...(roomType ? { tipo: roomType.id } : {}), desde: from, ...extra })}` as Route;

  return (
    <div className={styles.workspace}>
      {header}

      <SectionNav
        label="Secciones de tarifas"
        items={[
          { href: "#plan-title" as Route, label: "Plan y noches" },
          { href: "#quote-title" as Route, label: "Cotizar estadía" },
          ...(canManage
            ? [
                { href: "#cambiar" as Route, label: "Guardar cambios" },
                { href: "#configurar" as Route, label: "Configurar plan" },
              ]
            : []),
        ]}
      />
      <Alert tone="info" title="Alcance">
        Las cotizaciones no reservan inventario. Cambiar tarifas futuras no modifica el precio
        aceptado de reservas existentes. Booking.com/Expedia: no se publica ninguna tarifa ni
        restricción desde esta pantalla; la compatibilidad por canal se informará con esos
        adaptadores.
      </Alert>

      {plans.data.length === 0 ? (
        <Alert tone="info" title="No hay planes de tarifas">
          {canManage
            ? "Cree el primer plan indicando su moneda y el tratamiento de impuestos y cargos confirmado por el hotel."
            : "El propietario todavía no ha configurado tarifas."}
        </Alert>
      ) : null}

      {plan ? (
        <section className={`${styles.section} space-y-4`} aria-labelledby="plan-title">
          <div className="flex flex-wrap items-end gap-3">
            <form className={styles.toolbar} action="/tarifas">
              <label className="text-sm">
                <span className="block text-stone-600">Plan</span>
                <Select name="plan" defaultValue={plan.id}>
                  {plans.data.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.currency})
                    </option>
                  ))}
                </Select>
              </label>
              <label className="text-sm">
                <span className="block text-stone-600">Tipo de habitación</span>
                <Select name="tipo" defaultValue={roomType?.id}>
                  {roomTypes.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name}
                    </option>
                  ))}
                </Select>
              </label>
              <label className="text-sm">
                <span className="block text-stone-600">Desde</span>
                <Input type="date" name="desde" defaultValue={from} />
              </label>
              <button type="submit" className={buttonClass("secondary")}>
                Ver
              </button>
            </form>
            <div className="ml-auto flex gap-2">
              <Link
                className={buttonClass("ghost")}
                href={query({ desde: addDays(from, -GRID_NIGHTS) })}
              >
                ← Anterior
              </Link>
              <Link
                className={buttonClass("ghost")}
                href={query({ desde: addDays(from, GRID_NIGHTS) })}
              >
                Siguiente →
              </Link>
            </div>
          </div>

          <div id="plan-title" className="text-sm">
            <p>
              <span className="font-semibold">{plan.name}</span> · moneda {plan.currency} · revisión{" "}
              <span data-testid="plan-revision">{plan.revision}</span> ·{" "}
              {plan.stayLengthBasis === "arrival_night"
                ? "estadía mín./máx. según la noche de llegada"
                : "estadía mín./máx. según la regla más estricta de cada noche"}
            </p>
            {plan.chargesStatus === "pending" ? (
              <p className="text-red-800">
                Impuestos y cargos sin confirmar: este plan no produce precios hasta que el
                propietario los confirme.
              </p>
            ) : (
              <ul className="list-disc pl-5 text-stone-700">
                {chargeSummary(plan).map((line) => (
                  <li key={line}>{line}</li>
                ))}
                {plan.charges.length === 0 ? (
                  <li>Sin impuestos ni cargos adicionales (confirmado).</li>
                ) : null}
              </ul>
            )}
            {plan.isFixture ? (
              <p className="text-xs text-amber-800">
                Configuración ficticia: no es la política real del hotel.
              </p>
            ) : null}
          </div>

          {grid?.status === "ok" ? (
            <div data-testid="rate-grid">
              <DataTableFrame
                caption={`${roomType?.name ?? "Tipo de habitación"} · ${plan.currency} · 14 noches locales`}
              >
                <thead>
                  <tr className="text-left text-stone-600">
                    <th className="pr-2">{roomType?.name}</th>
                    {nights.map((night) => (
                      <th key={night} className="px-1 font-normal" data-night={night}>
                        {formatLocalDate(night)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  <tr className="align-top">
                    <td className="pr-2 text-stone-600">Tarifa</td>
                    {nights.map((night) => {
                      const rule = byDate.get(night);
                      return (
                        <td key={night} className="px-1" data-testid={`rate-${night}`}>
                          {rule?.amountMinor ? (
                            formatMinor(rule.amountMinor, plan.currency)
                          ) : (
                            <span className="text-red-700">Sin tarifa</span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                  <tr className="align-top">
                    <td className="pr-2 text-stone-600">Restricciones</td>
                    {nights.map((night) => {
                      const rule = byDate.get(night);
                      return (
                        <td key={night} className="px-1" data-testid={`restrictions-${night}`}>
                          {rule ? <RestrictionBadges rule={rule} /> : null}
                        </td>
                      );
                    })}
                  </tr>
                </tbody>
              </DataTableFrame>
            </div>
          ) : grid ? (
            <Alert tone="error">{grid.message}</Alert>
          ) : null}
        </section>
      ) : null}

      {plan && roomType ? (
        <QuoteForm
          plans={plans.data.map((p) => ({ id: p.id, name: p.name, currency: p.currency }))}
          roomTypes={roomTypes}
          defaults={{
            ratePlanId: plan.id,
            roomTypeId: roomType.id,
            arrival: from,
            departure: addDays(from, 2),
          }}
        />
      ) : null}

      {canManage && plan && roomType ? (
        <RateChangeForm
          key={`${plan.id}-${roomType.id}`}
          ratePlanId={plan.id}
          roomTypeId={roomType.id}
          roomTypeName={roomType.name}
          currency={plan.currency}
          revision={plan.revision}
          firstNight={from}
          lastNight={addDays(from, GRID_NIGHTS - 1)}
          idempotencyKey={crypto.randomUUID()}
        />
      ) : null}
      {!canManage ? (
        <Alert tone="info">
          Solo el personal con permiso de gestión de tarifas puede cambiar tarifas o restricciones.
        </Alert>
      ) : null}

      {canManage ? (
        <section id="configurar" className={`${styles.section} space-y-4`}>
          <h2 className="text-base font-semibold">
            {plan && !params.nuevo ? "Configuración del plan" : "Nuevo plan"}
          </h2>
          {plan && !params.nuevo ? (
            <Link href={query({ nuevo: "1" })} className="text-sm underline">
              Crear otro plan
            </Link>
          ) : null}
          <PlanForm
            key={params.nuevo ? "new" : plan?.id}
            defaults={planDefaults(params.nuevo ? undefined : plan, "")}
            idempotencyKey={crypto.randomUUID()}
          />
        </section>
      ) : null}

      {history && history.status !== "ok" ? (
        <Alert tone="error" title="Historial de tarifas no disponible">
          {history.message}
        </Alert>
      ) : null}
      {history?.status === "ok" && history.data.length > 0 ? (
        <section className={styles.section}>
          <h2 className="mb-2 text-base font-semibold">Historial de cambios</h2>
          <ul className={`${styles.history} text-sm`} data-testid="rate-history">
            {history.data.map((event: RateChangeEvent) => (
              <li key={`${event.revision}-${event.idempotencyKey}`}>
                Revisión {event.revision} · {event.from} a {addDays(event.to, -1)} ·{" "}
                {event.changedNights.length} noche(s) · {Object.keys(event.patch).join(", ")} · «
                {event.reason}» ·{" "}
                {new Date(event.occurredAt).toLocaleString("es-CR", {
                  timeZone: actor.property.timezone,
                })}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
