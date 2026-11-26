import type { Metadata } from "next";
import Link from "next/link";
import {
  addDays,
  formatLocalDate,
  isLocalDate,
  localToday,
  type LocalDate,
} from "@/contracts/dates";
import { STATUS_LABELS, type ReservationStatus } from "@/contracts/reservations";
import { authorize } from "@/modules/access";
import { createCloudbedsService, mirrorToEntries } from "@/modules/cloudbeds";
import { createUserClient } from "@/platform/supabase/server";
import { Alert } from "@/ui/alert";
import { buttonClass } from "@/ui/button";
import { PageHeader } from "@/ui/workspace";
import styles from "./calendar.module.css";
import { Input, Select } from "@/ui/field";
import { requireStaff } from "../staff-context";
import { CalendarGrid, StayList } from "./calendar-grid";
import { ImportFreshnessNote, readImportFreshness } from "../_lib/import-freshness";

export const metadata: Metadata = { title: "Calendario" };

const DEFAULT_NIGHTS = 14;
const RANGE_OPTIONS = [7, 14, 21, 31] as const;
/** Statuses the calendar interface returns (cancelled/no-show stays free inventory). */
const CALENDAR_STATUSES: ReservationStatus[] = ["pending", "confirmed", "in_house", "checked_out"];

export default async function CalendarPage({
  searchParams,
}: {
  searchParams: Promise<{ desde?: string; dias?: string; estado?: string; vista?: string }>;
}) {
  const { actor, reservations } = await requireStaff();
  const params = await searchParams;
  const today = localToday(actor.property.timezone);
  const from = params.desde && isLocalDate(params.desde) ? params.desde : today;
  const requested = Number(params.dias);
  const nightsCount =
    Number.isInteger(requested) && requested >= 7 && requested <= 31 ? requested : DEFAULT_NIGHTS;
  const to = addDays(from, nightsCount);
  const status = CALENDAR_STATUSES.includes(params.estado as ReservationStatus)
    ? (params.estado as ReservationStatus)
    : undefined;
  const onlyUnassigned = params.vista === "sin-asignar";

  const result = await reservations.getCalendarDisplay({ from, to });

  const link = (desde: LocalDate) => {
    const query = new URLSearchParams({ desde, dias: String(nightsCount) });
    if (status) query.set("estado", status);
    if (onlyUnassigned) query.set("vista", "sin-asignar");
    return `/calendario?${query.toString()}` as const;
  };
  const step = nightsCount >= 14 ? nightsCount : 7;

  const cloudbeds = createCloudbedsService(await createUserClient(), actor);
  const [mirror, freshness] = await Promise.all([
    cloudbeds.listMirror(from, to),
    readImportFreshness(actor.property.id),
  ]);
  const companion = result.status === "ok" && result.data.inventorySource === "cloudbeds";
  const allMirrored =
    result.status === "ok" && companion && mirror.status === "ok"
      ? mirrorToEntries(mirror.data, result.data.roomTypes)
      : [];
  const mirrored = allMirrored;
  const entries =
    result.status === "ok"
      ? [...result.data.entries, ...mirrored].filter(
          (e) => (!status || e.status === status) && (!onlyUnassigned || e.roomId === null),
        )
      : [];

  return (
    <div className="space-y-4">
      <PageHeader
        title="Calendario"
        eyebrow={`RECEPCIÓN / ${actor.property.name}`}
        description={
          <span data-testid="calendar-range">
            {formatLocalDate(from)} al {formatLocalDate(addDays(to, -1))} · {nightsCount} noches ·
            zona horaria {actor.property.timezone}
          </span>
        }
        actions={
          <Link href="/reservas" className={buttonClass("primary")}>
            Buscar reservas
          </Link>
        }
      />
      <ImportFreshnessNote result={freshness} />
      {companion ? (
        <Alert title="Modo acompañante de Cloudbeds">
          Disponibilidad sin verificar. Las reservas y cotizaciones se gestionan en Cloudbeds. Esta
          copia puede estar desactualizada; los informes locales no incluyen el historial Cloudbeds.
        </Alert>
      ) : null}
      {companion && mirror.status !== "ok" ? (
        <Alert tone="error" title="Copia incompleta">
          {mirror.message}
        </Alert>
      ) : null}
      {allMirrored.some((e) => !e.roomId) ? (
        <Alert title="Habitaciones sin correspondencia">
          Hay habitaciones Cloudbeds sin asignación local; la ocupación mostrada es parcial.
        </Alert>
      ) : null}
      <div className={styles.toolbar}>
        <nav aria-label="Navegación de fechas" className="flex flex-wrap gap-2">
          <Link href={link(addDays(from, -step))} className={buttonClass("secondary")}>
            ← {step === 7 ? "Semana anterior" : `${step} días antes`}
          </Link>
          <Link href={link(today)} className={buttonClass("secondary")}>
            Hoy
          </Link>
          <Link href={link(addDays(from, step))} className={buttonClass("secondary")}>
            {step === 7 ? "Semana siguiente" : `${step} días después`} →
          </Link>
        </nav>
        <span className="text-sm text-stone-600">
          {nightsCount} noches{status ? ` · ${STATUS_LABELS[status]}` : ""}
          {onlyUnassigned ? " · Solo sin asignar" : ""}
        </span>
        <details className={styles.filters} open={Boolean(status || onlyUnassigned)}>
          <summary className={buttonClass("secondary")}>Filtros</summary>
          <form
            method="get"
            aria-label="Rango y filtros del calendario"
            className={styles.filterForm}
          >
            <label>
              Desde
              <Input type="date" name="desde" defaultValue={from} />
            </label>
            <label>
              Noches visibles
              <Select name="dias" defaultValue={String(nightsCount)}>
                {RANGE_OPTIONS.map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </Select>
            </label>
            <label>
              Estado
              <Select name="estado" defaultValue={status ?? ""}>
                <option value="">Todos los activos</option>
                {CALENDAR_STATUSES.map((s) => (
                  <option key={s} value={s}>
                    {STATUS_LABELS[s]}
                  </option>
                ))}
              </Select>
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                name="vista"
                value="sin-asignar"
                defaultChecked={onlyUnassigned}
              />
              Solo sin asignar
            </label>
            <button type="submit" className={buttonClass("primary")}>
              Aplicar
            </button>
          </form>
        </details>
        {result.status === "ok" && !companion && authorize(actor, "reservations.manage") ? (
          <Link href="/reservas/nueva" className={buttonClass("secondary")}>
            Nueva reserva
          </Link>
        ) : null}
      </div>
      <p className="text-xs text-stone-600">
        Deslice la cuadrícula para recorrer las fechas.
        {companion
          ? " Los espacios vacíos son desconocidos; no confirman disponibilidad."
          : " Las barras terminan antes de la noche de salida."}
      </p>
      {result.status !== "ok" ? (
        <Alert tone="error" title="No se pudo cargar el calendario">
          {result.message}
        </Alert>
      ) : (
        <>
          <CalendarGrid view={result.data} entries={entries} today={today} />
          <details className="border-y border-stone-200 py-3" open>
            <summary className="min-h-11 cursor-pointer py-2 font-semibold">
              Lista de estadías y asignaciones
            </summary>
            <StayList
              view={result.data}
              entries={entries}
              canManage={!companion && authorize(actor, "reservations.manage")}
            />
          </details>
        </>
      )}
      <p className="text-xs text-stone-500">
        Los números indican disponibilidad local en modo PosadaOS. «Sin verificar» indica que no se
        puede confirmar disponibilidad en modo acompañante. Las noches siguen el calendario local
        del hotel: una salida el mismo día de otra llegada no se superpone. Borde punteado:
        pendiente · ↪/↦: tramo de un cambio de habitación. Las reservas canceladas no ocupan el
        calendario; búsquelas en «Buscar reservas».
      </p>
    </div>
  );
}
