import { readNestizStatus } from "@/modules/channels/nestiz/staff";
import { readAiosellConflicts } from "@/modules/channels/aiosell/staff";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { addDays, formatLocalDate, localToday } from "@/contracts/dates";
import { authorize } from "@/modules/access";
import {
  createCloudbedsService,
  mirrorToEntries,
  mirrorBalances,
  readInventorySource,
} from "@/modules/cloudbeds";
import { formatMinor } from "@/modules/rates/money-format";
import { createUserClient } from "@/platform/supabase/server";
import { Alert } from "@/ui/alert";
import { DirectBookingAlerts, readDirectBookingAlerts } from "./_lib/direct-booking-alerts";
import { cn } from "@/ui/cn";
import { DetailPanel } from "@/ui/detail-panel";
import { buttonClass } from "@/ui/button";
import { DataTableFrame, PageHeader, RoomMarker, StateLabel } from "@/ui/workspace";
import styles from "./desk.module.css";
import { requireFinanceStaff } from "../folios/_lib/services";
import { requireMessagingStaff } from "../mensajes/_lib/services";
import { requireOperationsStaff } from "../operaciones/_lib/services";
import { isMirrorStale } from "./_lib/read-health";
import { SourceModeForm } from "./_lib/source-mode-form";
import { readInboxForDay } from "./_lib/inbox";
import { CloudbedsSync } from "./_lib/cloudbeds-sync";
import { ImportFreshnessNote, readImportFreshness } from "../_lib/import-freshness";
import {
  buildDay,
  daySummary,
  formatStayRange,
  ROOM_STATE_LABELS,
  type DayRow,
  type RoomReadiness,
  type RoomState,
} from "./_lib/day";

export const metadata: Metadata = { title: "Hoy" };

const TABS = ["llegadas", "salidas", "en-casa", "limpieza", "mensajes"] as const;
type Tab = (typeof TABS)[number];

function RoomPill({ state }: { state: RoomState | null }) {
  if (!state) return <StateLabel>Sin asignar</StateLabel>;
  return (
    <StateLabel
      tone={
        state === "ready"
          ? "positive"
          : state === "dirty"
            ? "attention"
            : state === "out_of_service"
              ? "critical"
              : "neutral"
      }
    >
      {ROOM_STATE_LABELS[state]}
    </StateLabel>
  );
}

function PeopleTable({
  rows,
  owed,
  actionLabel,
  emptyText,
}: {
  rows: DayRow[];
  owed: ReadonlyMap<string, string>;
  actionLabel: string;
  emptyText: string;
}) {
  if (rows.length === 0) return <p className="px-2.5 py-4 text-stone-600">{emptyText}</p>;
  return (
    <DataTableFrame
      caption="Huéspedes del día · estadía, habitación y próximo paso"
      className={styles.people}
    >
      <thead>
        <tr className="text-xs font-semibold text-stone-600">
          <th scope="col">Huésped / estadía</th>
          <th className="px-2.5 py-2.5 font-semibold">Habitación</th>
          <th scope="col">Preparación</th>
          <th className="px-2.5 py-2.5 font-semibold">Saldo / fuente</th>
          <th className="px-2.5 py-2.5">
            <span className="sr-only">Acción</span>
          </th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => {
          const debt = owed.get(`${row.external ? "cloudbeds:" : ""}${row.reservationId}`);
          return (
            <tr
              key={row.stayItemId}
              className="border-t border-stone-100 transition-colors hover:bg-stone-50"
            >
              <td className="px-2.5 py-2">
                <Link
                  href={
                    (row.external
                      ? `/cloudbeds/${row.reservationId}`
                      : `/reservas/${row.reservationId}`) as Route
                  }
                  className="flex items-center gap-2.5 font-semibold hover:underline"
                >
                  {row.guestName}
                </Link>
                <div className="mt-1 text-xs text-stone-600">
                  {formatStayRange(row.arrival, row.departure)} · {row.nights}{" "}
                  {row.nights === 1 ? "noche" : "noches"} · {row.people}{" "}
                  {row.people === 1 ? "persona" : "personas"}
                </div>
              </td>
              <td>
                <RoomMarker code={row.roomCode} label={row.roomTypeName} />
              </td>
              <td>
                <RoomPill state={row.roomState} />
              </td>
              <td className="px-2.5 py-2">
                <div className="flex flex-col gap-0.5">
                  {debt ? (
                    <span className="font-bold text-sun-700">
                      {debt.startsWith("Saldo") ? debt : `Debe ${debt}`}
                    </span>
                  ) : null}
                  {row.external ? (
                    <span className="text-[13px] text-stone-600">Desde Cloudbeds</span>
                  ) : null}
                </div>
              </td>
              <td className="px-2.5 py-2 text-right">
                <DetailPanel
                  title={`Estadía de ${row.guestName}`}
                  href={
                    (row.external
                      ? `/cloudbeds/${row.reservationId}`
                      : `/reservas/${row.reservationId}`) as Route
                  }
                >
                  <p className="font-semibold">{row.guestName}</p>
                  <p>
                    {formatStayRange(row.arrival, row.departure)} · {row.nights} noches
                  </p>
                  <RoomMarker code={row.roomCode} />
                  <RoomPill state={row.roomState} />
                  {debt ? <p>{debt}</p> : null}
                  <p>
                    {row.external
                      ? "Copia de Cloudbeds · cambios en la fuente; disponibilidad sin verificar."
                      : "Registro local de PosadaOS"}
                  </p>
                </DetailPanel>

                {row.external ? (
                  <Link
                    href={`/cloudbeds/${row.reservationId}` as Route}
                    aria-label={`Ver en modo lectura: ${row.guestName}`}
                    className={buttonClass("secondary")}
                  >
                    Ver
                  </Link>
                ) : row.done ? (
                  <span className="text-[13px] font-bold text-brand-600">Listo</span>
                ) : (
                  <Link
                    href={`/reservas/${row.reservationId}/estadia` as Route}
                    aria-label={`${actionLabel}: ${row.guestName}`}
                    className={buttonClass("ghost")}
                  >
                    {actionLabel}
                  </Link>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </DataTableFrame>
  );
}

export default async function TodayPage({
  searchParams,
}: {
  searchParams: Promise<{ vista?: string }>;
}) {
  const { actor, reservations, finance } = await requireFinanceStaff();
  const { operations } = await requireOperationsStaff();
  const { messaging } = await requireMessagingStaff();
  const { vista } = await searchParams;
  const tab: Tab = TABS.includes(vista as Tab) ? (vista as Tab) : "llegadas";
  const timezone = actor.property.timezone;
  const today = localToday(timezone);

  const canSeeRooms = authorize(actor, "operations.manage");
  const canSeeMessages = authorize(actor, "messages.view");
  const [calendar, board, waiting, week] = await Promise.all([
    // From yesterday: stays leaving today no longer occupy today's night.
    reservations.getCalendarDisplay({ from: addDays(today, -1), to: addDays(today, 1) }),
    canSeeRooms ? operations.readRoomBoard(today) : null,
    canSeeMessages ? readInboxForDay(messaging) : null,
    reservations.getCalendarDisplay({ from: addDays(today, -7), to: addDays(today, 1) }),
  ]);
  if (calendar.status !== "ok") {
    return (
      <>
        <PageHeader
          title="Hoy"
          description={`${actor.property.name} · ${timezone}`}
          actions={
            <Link href={`/hoy?vista=${tab}`} className={buttonClass("secondary")}>
              Volver a intentar
            </Link>
          }
        />
        <Alert tone="error" title="No se pudo cargar el día">
          {calendar.message}
        </Alert>
      </>
    );
  }

  const readiness = new Map<string, RoomReadiness>(
    board?.status === "ok" ? board.data.map((r) => [r.roomId, r.readiness]) : [],
  );
  const channelClient = await createUserClient();
  const cloudbeds = createCloudbedsService(channelClient, actor);
  const [mirrorResult, syncResult, source, freshness, nestiz, aiosell, webBookings] =
    await Promise.all([
      cloudbeds.listMirror(addDays(today, -1), addDays(today, 1)),
      cloudbeds.getSyncStatus(),
      readInventorySource(channelClient, actor.property.id),
      readImportFreshness(actor.property.id),
      readNestizStatus(channelClient, actor.property.id),
      readAiosellConflicts(channelClient, actor.property.id),
      readDirectBookingAlerts(channelClient, actor.property.id),
    ]);
  if (source.status !== "ok")
    return (
      <>
        <PageHeader
          title="Hoy"
          description={`${actor.property.name} · ${timezone}`}
          actions={
            <Link href={`/hoy?vista=${tab}`} className={buttonClass("secondary")}>
              Volver a intentar
            </Link>
          }
        />
        <Alert tone="error" title="Fuente de inventario desconocida">
          {source.message}
        </Alert>
      </>
    );
  const companion = source.data.mode === "cloudbeds";
  const mirrorRows = companion && mirrorResult.status === "ok" ? mirrorResult.data : [];
  const syncStatus = syncResult.status === "ok" ? syncResult.data : null;
  const stale = isMirrorStale(syncStatus?.finishedAt ?? null, syncStatus?.ok ?? false);
  const occupancyUnknown =
    companion &&
    (mirrorResult.status !== "ok" ||
      stale ||
      mirrorToEntries(mirrorRows, calendar.data.roomTypes).some((e) => !e.roomId));
  // A clean local room is not verified ready when authoritative occupancy could not be read.
  if (occupancyUnknown)
    for (const [roomId, state] of readiness)
      if (state === "clean") readiness.set(roomId, "unknown");
  const day = buildDay(
    {
      ...calendar.data,
      entries: [...calendar.data.entries, ...mirrorToEntries(mirrorRows, calendar.data.roomTypes)],
    },
    today,
    readiness,
  );

  // Balances of everyone moving today. A failed read shows nothing rather than a false $0.
  const movingIds = [
    ...new Set(
      [...day.arrivals, ...day.departures]
        .filter((r) => !r.done && !r.external)
        .map((r) => r.reservationId),
    ),
  ];
  const summaries = await Promise.all(
    movingIds.map(async (id) => [id, await finance.getReservationFinancialSummary(id)] as const),
  );
  const owed = new Map<string, string>();
  const totals = new Map<string, bigint>();
  let financeIncomplete = false;
  for (const [id, summary] of summaries) {
    if (summary.status !== "ok") {
      financeIncomplete = true;
      owed.set(id, "Saldo desconocido");
      continue;
    }
    const debts = summary.data.folios.filter((f) => BigInt(f.balanceMinor) > 0n);
    if (debts.length === 0) continue;
    owed.set(id, debts.map((f) => formatMinor(f.balanceMinor, f.currency)).join(" + "));
    for (const f of debts)
      totals.set(f.currency, (totals.get(f.currency) ?? 0n) + BigInt(f.balanceMinor));
  }
  const moving = new Set(
    [...day.arrivals, ...day.departures]
      .filter((r) => !r.done && r.external)
      .map((r) => r.reservationId),
  );
  const balances = mirrorBalances(mirrorRows);
  for (const id of moving) {
    const balance = balances.get(id);
    if (!balance) {
      financeIncomplete = true;
      owed.set(`cloudbeds:${id}`, "Saldo desconocido o moneda sin verificar");
      continue;
    }
    if (BigInt(balance.amountMinor) <= 0n) continue;
    owed.set(`cloudbeds:${id}`, formatMinor(balance.amountMinor, balance.currency));
    totals.set(
      balance.currency,
      (totals.get(balance.currency) ?? 0n) + BigInt(balance.amountMinor),
    );
  }
  financeIncomplete ||= companion && (mirrorResult.status !== "ok" || stale);
  const owedTotal = [...totals].map(([c, v]) => formatMinor(v.toString(), c)).join(" + ") || null;
  const threads = waiting?.status === "ok" ? waiting.data.threads : [];
  const inboxIncomplete =
    canSeeMessages && (waiting?.status !== "ok" || waiting.data.completeness !== "complete");

  // The physical-room ring represents saved check-ins, not reservation demand.
  // Pending/unassigned room-stays must never be divided by physical inventory.
  const knownRoomIds = new Set(day.rooms.map((room) => room.id));
  const checkedInRoomCount = new Set(
    day.inHouse.flatMap((row) => (row.roomId && knownRoomIds.has(row.roomId) ? [row.roomId] : [])),
  ).size;

  const doneOf = (rows: DayRow[]) => rows.filter((r) => r.done).length;
  const counts: {
    key: Tab;
    label: string;
    value: number | "Sin dato";
    done?: number;
    total?: number;
  }[] = [
    {
      key: "llegadas",
      label: "Llegadas",
      value: day.arrivals.length,
      done: doneOf(day.arrivals),
      total: day.arrivals.length,
    },
    {
      key: "salidas",
      label: "Salidas",
      value: day.departures.length,
      done: doneOf(day.departures),
      total: day.departures.length,
    },
    { key: "en-casa", label: "En casa", value: day.inHouse.length },
    ...(canSeeRooms
      ? [
          {
            key: "limpieza" as const,
            label: "Por limpiar",
            value: board?.status === "ok" ? day.toClean.length : ("Sin dato" as const),
          },
        ]
      : []),
    ...(canSeeMessages
      ? [
          {
            key: "mensajes" as const,
            label: "Mensajes",
            value: waiting?.status === "ok" ? waiting.data.total : ("Sin dato" as const),
          },
        ]
      : []),
  ];
  const summary =
    board?.status === "ok" &&
    !financeIncomplete &&
    !inboxIncomplete &&
    !occupancyUnknown &&
    !companion
      ? daySummary(day, owedTotal)
      : "Resumen parcial: revise los avisos de datos faltantes.";
  // A successful API read does not establish full coverage of the hotel.
  const dayPartial = companion;

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <PageHeader
        title={`Hoy, ${formatLocalDate(today)}`}
        eyebrow={`RECEPCIÓN / ${actor.property.name}`}
        description={`${timezone} · Una vista de la jornada, según la fuente disponible.`}
        actions={
          <Link href="/calendario" className={buttonClass("primary")}>
            Ver calendario
          </Link>
        }
      />

      <ImportFreshnessNote result={freshness} />
      <DirectBookingAlerts bookings={webBookings} />
      {aiosell.conflicts.length > 0 ? (
        <Alert title="Conflictos de Aiosell pendientes">
          <Link href="/canales/aiosell#conflictos" className="font-semibold underline">
            Ver conflictos de Aiosell ({aiosell.conflicts.length})
          </Link>
        </Alert>
      ) : null}
      {!!nestiz.status?.open_conflicts ? (
        <Alert title="Conflictos de Nestiz pendientes">
          <Link href="/canales/nestiz#conflictos" className="font-semibold underline">
            Ver conflictos de Nestiz ({nestiz.status.open_conflicts})
          </Link>
        </Alert>
      ) : null}
      {companion ? (
        <Alert title="Modo acompañante de Cloudbeds">
          Disponibilidad sin verificar. Reserve y cotice en Cloudbeds. La ocupación es una copia
          parcial; los informes locales no incluyen Cloudbeds.
        </Alert>
      ) : null}
      {companion && (syncResult.status !== "ok" || stale) ? (
        <Alert title="Copia desactualizada o sin verificar">
          Sincronice y confirme los datos en Cloudbeds antes de actuar.
        </Alert>
      ) : null}
      {companion && mirrorResult.status !== "ok" ? (
        <Alert tone="error" title="Cloudbeds incompleto">
          {mirrorResult.message}
        </Alert>
      ) : null}
      {companion && mirrorToEntries(mirrorRows, calendar.data.roomTypes).some((e) => !e.roomId) ? (
        <Alert title="Ocupación parcial">
          Hay habitaciones de Cloudbeds sin correspondencia local.
        </Alert>
      ) : null}
      {canSeeRooms && board?.status !== "ok" ? (
        <Alert tone="error" title="Preparación de habitaciones desconocida">
          No se pudo leer el estado de limpieza. No confirme que las habitaciones están listas.
        </Alert>
      ) : null}
      {inboxIncomplete ? (
        <Alert tone="error" title="Mensajes incompletos">
          No se pudo verificar toda la bandeja. Revise Mensajes; no se puede confirmar que estén
          respondidos.
        </Alert>
      ) : null}
      {financeIncomplete ? (
        <Alert title="Cobros incompletos">
          Faltan saldos o monedas verificadas. El total es parcial y excluye importes desconocidos.
        </Alert>
      ) : null}
      <section aria-label="Resumen de la jornada" className={styles.metrics}>
        {counts
          .filter((c) => c.key !== "mensajes")
          .map((c) => (
            <Link href={`/hoy?vista=${c.key}` as Route} key={c.key} className={styles.metric}>
              <span>
                {c.label}
                <span aria-hidden="true"> ↗</span>
              </span>
              <strong>{c.value}</strong>
              <small>
                {["llegadas", "salidas", "en-casa"].includes(c.key) && companion
                  ? "Copia parcial · verificar en Cloudbeds"
                  : c.key === "limpieza"
                    ? "Estado de limpieza registrado"
                    : c.done !== undefined
                      ? `${c.done} registradas de ${c.total}`
                      : "Estadías locales registradas"}
              </small>
            </Link>
          ))}
      </section>
      <div className={styles.overview}>
        <section className={styles.card} aria-labelledby="week-heading">
          <div className={styles.cardHeading}>
            <div>
              <h2 id="week-heading">El ritmo de la semana</h2>
              <p>Entradas y salidas de habitaciones · registros locales</p>
            </div>
            <Link href="/calendario" className="text-sm font-semibold underline">
              Ver calendario ↗
            </Link>
          </div>
          <p className="text-xs text-stone-600">
            {formatLocalDate(addDays(today, -6))} — {formatLocalDate(today)}
          </p>
          {companion ? (
            <p className="py-8 text-sm text-stone-600">
              La copia parcial de Cloudbeds no establece el movimiento completo del hotel. Revise el
              calendario y la fuente.
            </p>
          ) : week.status !== "ok" ? (
            <Alert tone="error" title="Semana no disponible">
              {week.message}
            </Alert>
          ) : (
            (() => {
              // Calendar segments repeat a room-stay's full dates. Count each room-stay
              // once by its saved endpoints, including already checked-out records.
              const stays = [
                ...new Map(
                  week.data.entries
                    .filter((entry) =>
                      ["pending", "confirmed", "in_house", "checked_out"].includes(entry.status),
                    )
                    .map((entry) => [entry.stayItemId, entry]),
                ).values(),
              ];
              const days = Array.from({ length: 7 }, (_, i) => {
                const date = addDays(today, i - 6);
                return {
                  date,
                  arrivals: stays.filter((entry) => entry.stayArrival === date).length,
                  departures: stays.filter((entry) => entry.stayDeparture === date).length,
                };
              });
              const max = Math.max(1, ...days.flatMap((d) => [d.arrivals, d.departures]));
              return (
                <>
                  <p className={styles.legend}>
                    <span>● Llegadas</span>
                    <span>● Salidas</span>
                  </p>
                  <div
                    className={styles.chart}
                    role="img"
                    aria-label={days
                      .map(
                        (d) =>
                          `${formatLocalDate(d.date)}: ${d.arrivals} llegadas, ${d.departures} salidas`,
                      )
                      .join("; ")}
                  >
                    {days.map((d) => (
                      <div key={d.date} className={styles.chartDay}>
                        <div className={styles.bars}>
                          <i style={{ height: `${(d.arrivals / max) * 100}%` }} />
                          <i style={{ height: `${(d.departures / max) * 100}%` }} />
                        </div>
                        <span>
                          {formatLocalDate(
                            d.date,
                            new Intl.DateTimeFormat("es-CR", { weekday: "short", timeZone: "UTC" }),
                          )}
                        </span>
                        <small data-testid={`week-${d.date}`}>
                          {d.arrivals} / {d.departures}
                        </small>
                      </div>
                    ))}
                  </div>
                  <p className="mt-5 text-xs text-stone-600">
                    Fechas guardadas, no eventos de entrada/salida. Cada registro corresponde a una
                    habitación reservada; las reservas de varias habitaciones se muestran por
                    separado.
                  </p>
                </>
              );
            })()
          )}
        </section>
        <section className={styles.card} aria-labelledby="rooms-overview-heading">
          <div className={styles.cardHeading}>
            <div>
              <h2 id="rooms-overview-heading">Tu hotel, habitación a habitación</h2>
              <p>Ocupación y preparación son estados distintos.</p>
            </div>
          </div>
          <div className={styles.roomOverview}>
            {!companion && !occupancyUnknown && day.totalRooms > 0 ? (
              <div
                className={styles.ring}
                style={{
                  background: `conic-gradient(#315b45 ${(checkedInRoomCount / day.totalRooms) * 100}%, #d7e1be 0)`,
                }}
              >
                <div>
                  <strong>{day.totalRooms}</strong>
                  <span>habitaciones</span>
                </div>
              </div>
            ) : (
              <p className="text-sm text-stone-600">
                Ocupación sin verificar{day.totalRooms === 0 ? " · sin inventario local" : ""}
              </p>
            )}
            <dl className={styles.roomLegend}>
              <div>
                <dt>Con entrada registrada</dt>
                <dd data-testid="occupied-local-rooms">
                  {companion || occupancyUnknown ? "Sin verificar" : checkedInRoomCount}
                </dd>
              </div>
              <div>
                <dt>Sin entrada registrada</dt>
                <dd>
                  {companion || occupancyUnknown
                    ? "Sin verificar"
                    : day.totalRooms - checkedInRoomCount}
                </dd>
              </div>
              <div>
                <dt>Limpieza pendiente</dt>
                <dd>
                  {canSeeRooms && board?.status === "ok"
                    ? board.data.filter((r) => r.readiness === "dirty").length
                    : "Sin dato"}
                </dd>
              </div>
            </dl>
          </div>
          <p className="mt-5 text-xs text-stone-600">
            No tener entrada registrada no confirma disponibilidad para vender. La preparación se
            confirma en Limpieza.
          </p>
        </section>
      </div>
      <aside className={styles.assistantHint}>
        <span className="bosque-mini-orb" aria-hidden="true" />
        <div>
          <strong>Tu segundo par de ojos.</strong>
          <p>Consulta los datos del hotel o prepara el siguiente paso.</p>
        </div>
        <Link href="/asistente" className={buttonClass("secondary")}>
          Preguntar al asistente ↗
        </Link>
      </aside>
      {summary ? (
        <p
          data-testid="day-summary"
          className="border-y border-stone-200 py-3 text-sm text-stone-700"
        >
          {summary}
        </p>
      ) : null}

      <div className="flex flex-col gap-3.5">
        <nav aria-label="Actividad del día" className={styles.tabs}>
          {counts.map((c) => {
            const on = c.key === tab;
            return (
              <Link
                key={c.key}
                href={`/hoy?vista=${c.key}` as Route}
                aria-current={on ? "true" : undefined}
                data-testid={`count-${c.key}`}
                className={on ? styles.activeTab : undefined}
              >
                <span>{c.label}</span> <b>{c.value}</b>
                {(c.key === "mensajes" && inboxIncomplete) ||
                (["llegadas", "salidas", "en-casa"].includes(c.key) && dayPartial) ? (
                  <span className="text-xs"> · parcial</span>
                ) : null}
              </Link>
            );
          })}
        </nav>

        <div className="space-y-6">
          <section aria-label="Trabajo del día" className={styles.card}>
            {tab === "llegadas" ? (
              <PeopleTable
                rows={day.arrivals}
                owed={owed}
                actionLabel="Entrada"
                emptyText="Hoy no hay llegadas."
              />
            ) : null}
            {tab === "salidas" ? (
              <PeopleTable
                rows={day.departures}
                owed={owed}
                actionLabel="Salida"
                emptyText="Hoy no hay salidas."
              />
            ) : null}
            {tab === "en-casa" ? (
              <PeopleTable
                rows={day.inHouse}
                owed={owed}
                actionLabel="Ver estadía"
                emptyText="No hay huéspedes en casa."
              />
            ) : null}
            {tab === "limpieza" ? (
              <div className="flex flex-col">
                <p className="px-2.5 py-2.5 text-[13px] text-stone-600">
                  Primero las que reciben huéspedes hoy. El estado se cambia en Operaciones.
                </p>
                {board?.status !== "ok" ? (
                  <p className="px-2.5 py-4 text-stone-600">
                    Estado de limpieza sin verificar. Revise el aviso de preparación de
                    habitaciones.
                  </p>
                ) : day.toClean.length === 0 ? (
                  <p className="px-2.5 py-4 text-stone-600">
                    No hay habitaciones marcadas como sucias.
                  </p>
                ) : (
                  day.toClean.map((room) => (
                    <div
                      key={room.id}
                      className="flex items-center gap-3 border-t border-stone-100 px-2.5 py-2.5"
                    >
                      <span className="w-[72px] shrink-0 font-bold">{room.code}</span>
                      <RoomPill state={room.state} />
                      <span className="min-w-0 flex-1 text-sm text-stone-700">
                        {room.arrivingGuest ? `Entra ${room.arrivingGuest} hoy` : "Sin llegada hoy"}
                      </span>
                      <Link
                        href="/operaciones"
                        className="inline-flex h-9 items-center rounded-[10px] bg-brand-50 px-3 text-[13px] font-bold text-brand-600 hover:bg-brand-100"
                      >
                        Actualizar
                      </Link>
                    </div>
                  ))
                )}
              </div>
            ) : null}
            {tab === "mensajes" ? (
              <div className="flex flex-col pt-1.5">
                {waiting?.status === "ok" && waiting.data.total > threads.length ? (
                  <Link
                    href="/mensajes?pendientes=1"
                    className="px-2.5 py-2 font-semibold underline"
                  >
                    Ver los {waiting.data.total} mensajes pendientes
                  </Link>
                ) : null}
                {threads.length === 0 ? (
                  <p className="px-2.5 py-4 text-stone-600">
                    {inboxIncomplete
                      ? "Estado de mensajes sin verificar."
                      : "Todos los mensajes están respondidos."}
                  </p>
                ) : (
                  threads.map((t) => (
                    <Link
                      key={t.id}
                      href={`/mensajes/${t.id}` as Route}
                      className="flex items-center gap-3 rounded-xl px-2.5 py-2.5 transition-colors hover:bg-stone-50"
                    >
                      <span className="min-w-0 flex-1 truncate font-semibold">
                        {t.guest.state === "linked"
                          ? t.guest.fullName
                          : (t.subject ?? "Sin huésped vinculado")}
                      </span>
                      {t.hasDraft ? (
                        <span className="shrink-0 text-[13px] font-semibold text-brand-600">
                          Borrador listo
                        </span>
                      ) : null}
                    </Link>
                  ))
                )}
              </div>
            ) : null}
          </section>

          <section aria-labelledby="noche-h" className={styles.card}>
            <div className="mb-4 flex flex-wrap items-baseline justify-between gap-2">
              <h2 id="noche-h" className="text-base font-semibold">
                Registro de habitaciones
              </h2>
              <p className="text-sm text-stone-600">
                {occupancyUnknown || companion
                  ? "Ocupación sin verificar"
                  : `${checkedInRoomCount} de ${day.totalRooms} con entrada registrada`}
              </p>
            </div>
            {canSeeRooms ? (
              <div className={styles.rooms}>
                {day.rooms.map((room) => (
                  <Link
                    key={room.id}
                    href={
                      (room.reservationId
                        ? `${/^[0-9a-f]{8}-/.test(room.reservationId) ? "/reservas" : "/cloudbeds"}/${room.reservationId}`
                        : "/operaciones") as Route
                    }
                    className={cn("flex min-w-0 items-center gap-3 border-t border-stone-200 py-3")}
                  >
                    <RoomMarker code={room.code} />
                    <span className="text-[13px] font-medium">{ROOM_STATE_LABELS[room.state]}</span>
                  </Link>
                ))}
              </div>
            ) : null}
          </section>
        </div>
      </div>
      {source.status === "ok" && authorize(actor, "integrations.manage") ? (
        <SourceModeForm source={source.data} />
      ) : null}
      {cloudbeds.config.state !== "off" ? (
        <CloudbedsSync
          canSync={authorize(actor, "integrations.manage") && cloudbeds.config.state === "ready"}
          isTest={cloudbeds.config.state === "ready" && cloudbeds.config.mode === "fake"}
          lastSync={
            syncStatus?.finishedAt
              ? new Intl.DateTimeFormat("es-CR", {
                  dateStyle: "short",
                  timeStyle: "short",
                  timeZone: timezone,
                }).format(new Date(syncStatus.finishedAt))
              : null
          }
          lastError={syncStatus?.errorMessage ?? null}
        />
      ) : null}
    </div>
  );
}
