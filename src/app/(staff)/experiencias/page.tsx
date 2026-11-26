import type { Metadata, Route } from "next";
import Link from "next/link";
import { formatLocalDate, localToday, parseLocalDate } from "@/contracts/dates";
import {
  BOOKING_STATUSES,
  KIND_LABELS,
  STATUS_LABELS,
  chargeState,
  type BookingStatus,
} from "@/modules/experiences";
import { Alert } from "@/ui/alert";
import { buttonClass } from "@/ui/button";
import { Select } from "@/ui/field";
import { money } from "./_lib/format";
import { PageHeader, DataTableFrame, ListToolbar } from "@/ui/workspace";
import { BookingState, ChargeLabel, MoneyText } from "./_lib/presentation";
import styles from "./experiences.module.css";
import { requireExperienceStaff } from "./_lib/services";

export const metadata: Metadata = { title: "Experiencias" };

export default async function ExperiencesPage({
  searchParams,
}: {
  searchParams: Promise<{ estado?: string; todas?: string }>;
}) {
  const { experiences, actor } = await requireExperienceStaff();
  const { estado, todas } = await searchParams;
  const status = (BOOKING_STATUSES as readonly string[]).includes(estado ?? "")
    ? [estado as BookingStatus]
    : undefined;
  const today = localToday(actor.property.timezone);
  const result = await experiences.listBookings({ from: todas ? undefined : today, status });
  return (
    <div className={`${styles.workspace} space-y-6`}>
      <PageHeader
        title="Experiencias: tours y traslados"
        eyebrow={actor.property.name}
        description="Una solicitud queda pendiente hasta que el proveedor confirme. Figurar aquí no reserva cupo con el proveedor."
        actions={
          <>
            <Link href="/experiencias/catalogo" className={buttonClass("secondary")}>
              Catálogo
            </Link>
            <Link href="/experiencias/nueva" className={buttonClass()}>
              Nueva solicitud
            </Link>
          </>
        }
      />
      <ListToolbar
        summary={
          todas
            ? "Todas las fechas · orden cronológico"
            : `Desde ${formatLocalDate(today)} · hora local del hotel (${actor.property.timezone})`
        }
      >
        <form
          method="get"
          className="flex flex-wrap items-end gap-3"
          aria-label="Filtrar experiencias"
        >
          <label className="text-sm">
            <span className="mb-1 block font-medium">Estado</span>
            <Select name="estado" defaultValue={estado ?? ""} className="w-full sm:w-60">
              <option value="">Todos</option>
              {BOOKING_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {STATUS_LABELS[s]}
                </option>
              ))}
            </Select>
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" name="todas" value="1" defaultChecked={Boolean(todas)} /> Incluir
            fechas pasadas
          </label>
          <button className={buttonClass("secondary")} type="submit">
            Filtrar
          </button>
        </form>
      </ListToolbar>
      {result.status !== "ok" ? (
        <Alert tone="error" title="No se pudieron consultar las experiencias">
          {result.message}
        </Alert>
      ) : result.data.length === 0 ? (
        <Alert>No hay experiencias para este filtro.</Alert>
      ) : (
        <div data-testid="experience-list">
          <DataTableFrame
            className={styles.register}
            caption={`Tours y traslados solicitados · ${result.data.length} registros`}
          >
            <thead className="text-left text-xs text-stone-500">
              <tr>
                <th scope="col" className="px-4 py-3">
                  Fecha y hora
                </th>
                <th scope="col" className="px-4 py-3">
                  Servicio
                </th>
                <th scope="col" className="px-4 py-3">
                  Reserva
                </th>
                <th scope="col" className="px-4 py-3">
                  Personas / recogida
                </th>
                <th scope="col" className="px-4 py-3">
                  Estado
                </th>
                <th scope="col" className="px-4 py-3">
                  Folio
                </th>
                <th scope="col" className="px-4 py-3">
                  Total
                </th>
              </tr>
            </thead>
            <tbody>
              {result.data.map((b) => {
                const charge = chargeState(b);
                return (
                  <tr key={b.id} className="border-t border-stone-100" data-testid="experience-row">
                    <td className="px-4 py-3" data-label="Fecha y hora">
                      {formatLocalDate(parseLocalDate(b.serviceDate))} · {b.startTime}
                    </td>
                    <td className="px-4 py-3" data-label="Servicio">
                      <Link
                        href={`/experiencias/${b.id}` as Route}
                        className="font-medium underline"
                      >
                        {b.itemName}
                      </Link>
                      <span className="block text-xs text-stone-500">
                        {KIND_LABELS[b.kind]} · {b.supplierName}
                      </span>
                    </td>
                    <td className="px-4 py-3" data-label="Reserva">
                      <Link
                        href={`/experiencias/itinerario/${b.reservationId}` as Route}
                        className="underline"
                      >
                        {b.reservationCode ?? "Reserva"}
                      </Link>
                      {b.guestName ? (
                        <span className="block text-xs text-stone-500">{b.guestName}</span>
                      ) : null}
                    </td>
                    <td className="px-4 py-3" data-label="Personas / recogida">
                      {b.pax} personas
                      <small>
                        {b.pickupLocation ?? "Recogida por confirmar"} ·{" "}
                        {b.pickupTime ?? "Hora por confirmar"}
                      </small>
                    </td>
                    <td className="px-4 py-3" data-label="Estado">
                      <BookingState status={b.status} />
                      {b.supplierReference ? <small>Ref. {b.supplierReference}</small> : null}
                    </td>
                    <td className="px-4 py-3" data-label="Folio">
                      <ChargeLabel state={charge} />
                    </td>
                    <td className="px-4 py-3" data-label="Venta">
                      <MoneyText value={money(b.totalMinor, b.currency)} />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </DataTableFrame>
        </div>
      )}
    </div>
  );
}
