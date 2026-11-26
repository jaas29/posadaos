import { PageHeader, DataTableFrame } from "@/ui/workspace";
import styles from "./_components/records.module.css";
import type { Metadata } from "next";
import Link from "next/link";
import { DetailPanel } from "@/ui/detail-panel";
import {
  addDays,
  formatLocalDate,
  isLocalDate,
  localToday,
  nightsBetween,
  type LocalDate,
} from "@/contracts/dates";
import {
  RESERVATION_STATUSES,
  STATUS_LABELS,
  type ReservationSearchInput,
  type ReservationStatus,
} from "@/contracts/reservations";
import { MAX_CALENDAR_NIGHTS } from "@/modules/reservations";
import { authorize } from "@/modules/access";
import { readInventorySource } from "@/modules/cloudbeds/source";
import { createUserClient } from "@/platform/supabase/server";
import { Alert } from "@/ui/alert";
import { Badge } from "@/ui/badge";
import { buttonClass } from "@/ui/button";
import { Input, Select } from "@/ui/field";
import { requireStaff } from "../staff-context";
import { CapabilityNotice } from "./_lib/capability-notice";
import { loadRoomTypes } from "./_lib/load";
import { roomLookup, SegmentList, type RoomLookup } from "./_lib/segment-list";
import { buildRangeListing, fromDetail, type ListedReservation } from "./_lib/listing";

export const metadata: Metadata = { title: "Reservas" };

const SEARCH_LIMIT = 50;

type Params = { q?: string; estado?: string; desde?: string; hasta?: string };

export default async function ReservationsPage({
  searchParams,
}: {
  searchParams: Promise<Params>;
}) {
  const { actor, reservations } = await requireStaff();
  const params = await searchParams;
  const today = localToday(actor.property.timezone);
  const query = (params.q ?? "").trim().slice(0, 100);
  const status = (RESERVATION_STATUSES as readonly string[]).includes(params.estado ?? "")
    ? (params.estado as ReservationStatus)
    : undefined;
  const from = params.desde && isLocalDate(params.desde) ? params.desde : undefined;
  const to = params.hasta && isLocalDate(params.hasta) ? params.hasta : undefined;
  const rangeInvalid = Boolean(from && to && to <= from);
  const searched = Boolean(query || status || from || to);
  const [roomTypes, inventorySource] = await Promise.all([
    loadRoomTypes(actor),
    readInventorySource(await createUserClient(), actor.property.id),
  ]);
  const canCreate =
    authorize(actor, "reservations.manage") &&
    inventorySource.status === "ok" &&
    inventorySource.data.mode === "posadaos";
  const rooms = roomLookup(roomTypes ?? []);

  let rows: ListedReservation[] = [];
  let hasMore = false;
  let error: string | undefined;
  let mode: "search" | "calendar" = "search";
  let listedRange: { from: LocalDate; to: LocalDate } | undefined;

  if (rangeInvalid) {
    error = "La fecha «hasta» debe ser posterior a «desde».";
  } else if (reservations.searchReservations) {
    if (searched) {
      const input: ReservationSearchInput = { query, status, from, to, limit: SEARCH_LIMIT };
      const result = await reservations.searchReservations(input);
      if (result.status === "ok") {
        rows = result.data.reservations.map(fromDetail);
        hasMore = result.data.hasMore;
      } else error = result.message;
    }
  } else {
    // Without search, list active bookings in a date range through the calendar interface.
    mode = "calendar";
    const rangeFrom = from ?? today;
    let rangeTo = to ?? addDays(rangeFrom, 31);
    if (nightsBetween(rangeFrom, rangeTo) > MAX_CALENDAR_NIGHTS) {
      rangeTo = addDays(rangeFrom, MAX_CALENDAR_NIGHTS);
    }
    listedRange = { from: rangeFrom, to: rangeTo };
    const calendar = await reservations.getCalendar(listedRange);
    if (calendar.status === "ok") {
      rows = buildRangeListing(calendar.data, status);
    } else error = calendar.message;
  }

  return (
    <div className={`${styles.workspace} space-y-6`}>
      <PageHeader
        title="Reservas"
        eyebrow={actor.property.name}
        description="Busque por huésped, contacto o fechas de la estadía."
        actions={
          <>
            {" "}
            <div className="flex gap-2">
              <Link href="/calendario" className={buttonClass("secondary")}>
                Calendario
              </Link>
              {canCreate ? (
                <Link href="/reservas/nueva" className={buttonClass("primary")}>
                  Nueva reserva
                </Link>
              ) : null}
            </div>
          </>
        }
      />

      <form
        method="get"
        role="search"
        aria-label="Buscar reservas"
        className="flex flex-wrap items-end gap-3 rounded-lg border border-stone-200 bg-white p-4"
      >
        <label className="text-sm">
          <span className="block text-xs text-stone-600">Código, nombre, correo o teléfono</span>
          <Input
            name="q"
            defaultValue={query}
            className="w-full sm:w-72"
            disabled={mode === "calendar"}
            aria-describedby={mode === "calendar" ? "search-unavailable" : undefined}
          />
        </label>
        <label className="text-sm">
          <span className="block text-xs text-stone-600">Estado</span>
          <Select name="estado" defaultValue={status ?? ""} className="w-48">
            <option value="">Todos</option>
            {RESERVATION_STATUSES.map((s) => (
              <option key={s} value={s}>
                {STATUS_LABELS[s]}
              </option>
            ))}
          </Select>
        </label>
        <label className="text-sm">
          <span className="block text-xs text-stone-600">Estadías desde</span>
          <Input type="date" name="desde" defaultValue={from} className="w-40" />
        </label>
        <label className="text-sm">
          <span className="block text-xs text-stone-600">Hasta (exclusivo)</span>
          <Input type="date" name="hasta" defaultValue={to} className="w-40" />
        </label>
        <button type="submit" className={buttonClass("secondary")}>
          {mode === "calendar" ? "Filtrar" : "Buscar"}
        </button>
      </form>

      {mode === "calendar" ? (
        <div id="search-unavailable" className="space-y-2">
          <CapabilityNotice missing={["searchReservations"]} />
          {listedRange ? (
            <p className="text-sm text-stone-600" data-testid="listing-mode">
              Mostrando reservas activas del calendario entre {formatLocalDate(listedRange.from)} y{" "}
              {formatLocalDate(addDays(listedRange.to, -1))} (máximo {MAX_CALENDAR_NIGHTS} noches).
              Las reservas canceladas no aparecen en esta vista.
            </p>
          ) : null}
        </div>
      ) : null}

      {error ? (
        <Alert tone="error" title="No se pudo completar la búsqueda">
          {error}
        </Alert>
      ) : mode === "search" && !searched ? (
        <p className="text-sm text-stone-600">
          Escriba un código, nombre o contacto, o elija un estado o rango de fechas.
        </p>
      ) : rows.length === 0 ? (
        <p className="rounded-lg border border-stone-200 bg-white px-4 py-6 text-center text-sm text-stone-600">
          No se encontraron reservas con esos criterios.
        </p>
      ) : (
        <div data-testid="reservation-results">
          <div className="sm:hidden">
            <p className="border-y border-stone-200 py-3 text-xs text-stone-600">
              {rows.length} reserva(s) mostrada(s){hasMore ? " · hay más resultados" : ""}
            </p>
            <ul className="divide-y divide-stone-200">
              {rows.map((r) => (
                <li key={r.id} className="space-y-3 py-4">
                  <p className="font-semibold">{r.guestName}</p>
                  <p className="text-sm text-stone-600">{r.contact ?? "Sin datos de contacto"}</p>
                  <Badge>{STATUS_LABELS[r.status]}</Badge>
                  <ul className="space-y-3">
                    {r.items.map((item) => (
                      <li key={item.id}>
                        <p className="text-sm">
                          {item.roomTypeName} · {formatLocalDate(item.arrival)} →{" "}
                          {formatLocalDate(item.departure)}
                        </p>
                        <SegmentList itemId={item.id} segments={item.segments} rooms={rooms} />
                      </li>
                    ))}
                  </ul>
                  <div className="flex flex-wrap items-center gap-3">
                    <Link href={`/reservas/${r.id}`} className="text-brand-700 underline">
                      Ver reserva {r.code}
                    </Link>
                    <ReservationPreview reservation={r} rooms={rooms} />
                  </div>
                </li>
              ))}
            </ul>
          </div>
          <DataTableFrame
            className="hidden sm:block"
            caption={`Reservas: ${rows.length} resultado(s) mostrado(s)${hasMore ? " · hay más resultados; refine la búsqueda" : ""}`}
          >
            <thead className="text-left text-xs text-stone-500">
              <tr>
                <th className="px-4 py-2 font-medium">Huésped / reserva</th>
                <th className="px-4 py-2 font-medium">Contacto</th>
                <th className="px-4 py-2 font-medium">Estado</th>
                <th className="px-4 py-2 font-medium">Llegada</th>
                <th className="px-4 py-2 font-medium">Salida</th>
                <th className="px-4 py-2 font-medium">Habitaciones</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const arrival = r.items.reduce<LocalDate | undefined>(
                  (min, i) => (!min || i.arrival < min ? i.arrival : min),
                  undefined,
                );
                const departure = r.items.reduce<LocalDate | undefined>(
                  (max, i) => (!max || i.departure > max ? i.departure : max),
                  undefined,
                );
                return (
                  <tr key={r.id} className="border-t border-stone-100 align-top" data-code={r.code}>
                    <td className="px-4 py-2">
                      <p className="mb-1 font-semibold">{r.guestName}</p>
                      <Link
                        href={`/reservas/${r.id}`}
                        className="font-medium text-brand-700 underline"
                      >
                        {r.code}
                      </Link>
                      <ReservationPreview reservation={r} rooms={rooms} />
                    </td>
                    <td className="px-4 py-2">
                      {r.contact ? (
                        <span className="block text-xs text-stone-500">{r.contact}</span>
                      ) : (
                        "Sin contacto"
                      )}
                    </td>
                    <td className="px-4 py-2">
                      <Badge>{STATUS_LABELS[r.status]}</Badge>
                    </td>
                    <td className="px-4 py-2">{arrival ? formatLocalDate(arrival) : "—"}</td>
                    <td className="px-4 py-2">{departure ? formatLocalDate(departure) : "—"}</td>
                    <td className="px-4 py-2">
                      <ul className="space-y-1">
                        {r.items.map((item) => (
                          <li key={item.id}>
                            <span className="text-xs text-stone-600">{item.roomTypeName}</span>
                            <SegmentList itemId={item.id} segments={item.segments} rooms={rooms} />
                          </li>
                        ))}
                      </ul>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </DataTableFrame>
          {hasMore ? (
            <p className="border-t border-stone-200 px-4 py-2 text-xs text-stone-600">
              Hay más resultados. Refine la búsqueda para verlos (se muestran {rows.length}).
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}

function ReservationPreview({
  reservation: r,
  rooms,
}: {
  reservation: ListedReservation;
  rooms: RoomLookup;
}) {
  return (
    <DetailPanel title={`Reserva ${r.code}`} href={`/reservas/${r.id}`}>
      <p className="font-semibold">
        {r.guestName} · {STATUS_LABELS[r.status]}
      </p>
      {r.contact ? <p>{r.contact}</p> : null}
      <ul className="space-y-3">
        {r.items.map((item) => (
          <li key={item.id}>
            {item.roomTypeName} · {formatLocalDate(item.arrival)} →{" "}
            {formatLocalDate(item.departure)}
            <SegmentList itemId={item.id} segments={item.segments} rooms={rooms} />
          </li>
        ))}
      </ul>
    </DetailPanel>
  );
}
