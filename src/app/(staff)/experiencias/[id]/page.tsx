import type { Metadata, Route } from "next";
import Link from "next/link";
import { formatLocalDate, localToday, parseLocalDate } from "@/contracts/dates";
import { authorize } from "@/modules/access";
import {
  KIND_LABELS,
  PRICING_LABELS,
  canApply,
  chargeState,
  commission,
} from "@/modules/experiences";
import { Alert } from "@/ui/alert";
import { money } from "../_lib/format";
import {
  BookingForm,
  CloseForm,
  ConfirmForm,
  PostChargeForm,
  ReverseChargeForm,
} from "../_lib/forms";
import { RecordHeader, SectionNav } from "@/ui/workspace";
import { BookingState, ChargeLabel, ExperienceError, MoneyText } from "../_lib/presentation";
import styles from "../experiences.module.css";
import { requireExperienceStaff } from "../_lib/services";

export const metadata: Metadata = { title: "Experiencia" };

const OUTCOMES: Record<string, string> = {
  solicitada: "Solicitud registrada. Queda pendiente hasta que el proveedor confirme.",
  repetida: "Esta solicitud ya se había procesado; no se duplicó.",
  modificada: "Solicitud modificada.",
  rechazada: "Marcada como rechazada por el proveedor. No se generó ningún cargo.",
  cancelada:
    "Experiencia cancelada. La cancelación no reembolsa: cualquier cargo sigue en el folio hasta que alguien con permiso financiero lo revierta.",
  cargo: "Cargo registrado en el folio (una sola vez).",
  revertido: "Cargo revertido en el folio.",
};

const EVENT_LABELS: Record<string, string> = {
  requested: "Solicitada",
  changed: "Modificada",
  confirmed: "Confirmada por proveedor",
  declined: "Rechazada por proveedor",
  cancelled: "Cancelada",
  charge_posted: "Cargo registrado en folio",
  charge_reversed: "Cargo revertido",
};

function chargeNotice(cargo?: string, detalle?: string) {
  if (cargo === "registrado")
    return { tone: "success" as const, text: "Cargo registrado en el folio (una sola vez)." };
  if (cargo === "manual")
    return {
      tone: "info" as const,
      text: "Este servicio se carga al folio solo por acción del personal. Use «Registrar cargo en folio» cuando corresponda.",
    };
  if (cargo === "fallo")
    return {
      tone: "error" as const,
      text:
        detalle === "permission_denied"
          ? "La experiencia quedó confirmada, pero su usuario no puede registrar cargos en el folio. El cargo queda pendiente."
          : "La experiencia quedó confirmada, pero el cargo no se pudo registrar. Queda pendiente: use «Registrar cargo en folio» para reintentar (no se duplicará).",
    };
  return null;
}

export default async function ExperienceDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ resultado?: string; cargo?: string; detalle?: string }>;
}) {
  const { id } = await params;
  const { resultado, cargo, detalle } = await searchParams;
  const { experiences, guests, actor } = await requireExperienceStaff();
  const result = await experiences.getBooking(id);
  if (result.status !== "ok") {
    return <ExperienceError title="Experiencia no disponible" message={result.message} />;
  }
  const b = result.data;
  const charge = chargeState(b);
  const margin = commission(b.totalMinor, b.supplierCostTotalMinor);
  const canManage = authorize(actor, "operations.manage");
  const notice = resultado === "confirmada" ? chargeNotice(cargo, detalle) : null;
  const reservationGuests = canApply("change", b.status)
    ? await guests.listReservationGuests(b.reservationId)
    : null;

  return (
    <div className={`${styles.workspace} space-y-6`}>
      <RecordHeader
        title={b.itemName}
        eyebrow={KIND_LABELS[b.kind]}
        back={{ href: "/experiencias", label: "Experiencias" }}
        description={`${b.guestName ?? "Toda la reserva"} · ${b.reservationCode ?? "Reserva"}`}
        identity={
          <span className="text-sm">
            {formatLocalDate(parseLocalDate(b.serviceDate))} · {b.startTime || "Hora por confirmar"}{" "}
            · {b.pax} personas
          </span>
        }
        status={
          <>
            <BookingState status={b.status} />
            <ChargeLabel state={charge} />
          </>
        }
      />
      <SectionNav
        items={[
          { href: "#servicio" as Route, label: "Servicio" },
          { href: "#acciones" as Route, label: "Gestionar solicitud" },
          { href: "#historial" as Route, label: "Historial" },
        ]}
      />
      {resultado && OUTCOMES[resultado] ? (
        <Alert tone="success">
          <span data-testid="exp-result">{OUTCOMES[resultado]}</span>
        </Alert>
      ) : null}
      {notice ? (
        <Alert tone={notice.tone}>
          <span data-testid="charge-notice">{notice.text}</span>
        </Alert>
      ) : null}
      {b.status === "requested" ? (
        <Alert title="Pendiente de confirmación del proveedor">
          Esta solicitud no garantiza cupo con el proveedor. Confírmela solo cuando el proveedor la
          acepte y le dé una referencia.
        </Alert>
      ) : null}

      <div className="ui-record-grid" id="servicio">
        <section className={styles.section}>
          <h2>Horario y recogida</h2>
          <dl className={`${styles.facts} text-sm`}>
            <div>
              <dt>Servicio</dt>
              <dd>
                {formatLocalDate(parseLocalDate(b.serviceDate))} ·{" "}
                {b.startTime || "Hora por confirmar"}
              </dd>
            </div>
            <div>
              <dt>Recogida</dt>
              <dd>
                {b.pickupLocation ?? "Lugar por confirmar"}
                <span className="block text-stone-600">
                  {b.pickupTime ? `Hora: ${b.pickupTime}` : "Hora por confirmar"}
                </span>
              </dd>
            </div>
            {b.flightNumber ? (
              <div>
                <dt>Vuelo</dt>
                <dd>{b.flightNumber}</dd>
              </div>
            ) : null}
            <div>
              <dt>Proveedor</dt>
              <dd>
                {b.supplierName ?? "Sin proveedor registrado"}
                <div className="mt-2">
                  <BookingState status={b.status} marker={false} />
                </div>
                {b.supplierReference ? (
                  <p className="mt-2">Referencia proveedor: {b.supplierReference}</p>
                ) : (
                  <p className="mt-2 text-stone-600">Sin referencia de confirmación guardada.</p>
                )}
              </dd>
            </div>
            <div>
              <dt>Estadía</dt>
              <dd>
                <Link href={`/reservas/${b.reservationId}` as Route} className="underline">
                  {b.reservationCode ?? "Ver reserva"}
                </Link>{" "}
                ·{" "}
                <Link
                  href={`/experiencias/itinerario/${b.reservationId}` as Route}
                  className="underline"
                >
                  Itinerario
                </Link>
                <p>{b.guestName ?? "Toda la reserva"}</p>
              </dd>
            </div>
            {b.notes ? (
              <div>
                <dt>Notas del personal</dt>
                <dd className="whitespace-pre-wrap">{b.notes}</dd>
              </div>
            ) : null}
          </dl>
        </section>
        <aside className={styles.context} aria-label="Venta y costo">
          <h2 className="text-lg font-semibold">Venta</h2>
          <p className="mt-3 break-words text-2xl font-semibold" data-testid="booking-total">
            <MoneyText value={money(b.totalMinor, b.currency)} />
          </p>
          <p className="mt-2 text-sm text-stone-600">
            {money(b.unitPriceMinor, b.currency)} {PRICING_LABELS[b.pricingUnit]}
          </p>
          <dl className={`${styles.facts} mt-4 text-sm`}>
            <div>
              <dt>Costo proveedor</dt>
              <dd>
                {b.supplierCostTotalMinor === null
                  ? "No registrado"
                  : money(b.supplierCostTotalMinor, b.currency)}
              </dd>
            </div>
            <div>
              <dt>Comisión</dt>
              <dd>{margin === null ? "Desconocida" : money(margin, b.currency)}</dd>
            </div>
          </dl>
          <p className="mt-3 text-xs text-stone-600">
            Importes en {b.currency}. No se convierten ni se suman monedas distintas.
          </p>
          <div className="mt-4">
            <ChargeLabel state={charge} marker={false} />
          </div>
          <Link
            href={`/folios/reserva/${b.reservationId}` as Route}
            className="mt-4 inline-block text-sm underline"
          >
            Ver folio
          </Link>
        </aside>
      </div>

      {canManage ? (
        <section className={`${styles.section} space-y-4`} id="acciones">
          <h2>Gestionar solicitud</h2>
          {canApply("confirm", b.status) ? (
            <ConfirmForm
              bookingId={b.id}
              revision={b.revision}
              idempotencyKey={crypto.randomUUID()}
            />
          ) : null}
          {canApply("decline", b.status) ? (
            <CloseForm
              kind="decline"
              bookingId={b.id}
              revision={b.revision}
              idempotencyKey={crypto.randomUUID()}
            />
          ) : null}
          {charge === "pending" ? (
            authorize(actor, "finance.post") ? (
              <PostChargeForm bookingId={b.id} />
            ) : (
              <p className="text-sm text-stone-600">
                El cargo queda pendiente: su rol no puede registrar cargos en el folio.
              </p>
            )
          ) : null}
          {canApply("cancel", b.status) ? (
            <CloseForm
              kind="cancel"
              bookingId={b.id}
              revision={b.revision}
              idempotencyKey={crypto.randomUUID()}
              note={
                charge === "posted"
                  ? "Cancelar no reembolsa ni revierte el cargo del folio. La reversión es una acción financiera aparte."
                  : undefined
              }
            />
          ) : null}
          {b.status === "cancelled" && charge === "posted" ? (
            <div className="space-y-2" data-testid="reversal-section">
              <p className="text-sm">
                El cargo de esta experiencia cancelada sigue en el folio. Solo se revierte con una
                acción explícita de alguien con permiso de reversión financiera.
              </p>
              {authorize(actor, "finance.reverse") ? (
                <ReverseChargeForm bookingId={b.id} idempotencyKey={crypto.randomUUID()} />
              ) : (
                <p className="text-sm text-stone-600" data-testid="reversal-not-permitted">
                  Su rol no puede revertir cargos. Pida a un propietario/a que lo revise.
                </p>
              )}
            </div>
          ) : null}
          {!canApply("confirm", b.status) &&
          !canApply("cancel", b.status) &&
          charge !== "pending" &&
          !(b.status === "cancelled" && charge === "posted") ? (
            <p className="text-sm text-stone-600">No hay acciones disponibles en este estado.</p>
          ) : null}
        </section>
      ) : (
        <Alert tone="error">Su rol no puede gestionar tours ni traslados en este hotel.</Alert>
      )}

      {canManage && canApply("change", b.status) ? (
        <details className={`${styles.section} ${styles.form}`}>
          <summary className="cursor-pointer font-semibold">Modificar solicitud</summary>
          <div className="mt-4">
            <BookingForm
              idempotencyKey={crypto.randomUUID()}
              minDate={localToday(actor.property.timezone)}
              maxDate="9999-12-31"
              guests={
                reservationGuests?.status === "ok"
                  ? reservationGuests.data.map((g) => ({ id: g.guestId, name: g.fullName }))
                  : []
              }
              defaults={{
                bookingId: b.id,
                revision: b.revision,
                guestId: b.guestId,
                serviceDate: b.serviceDate,
                startTime: b.startTime,
                pax: b.pax,
                pickupLocation: b.pickupLocation,
                pickupTime: b.pickupTime,
                flightNumber: b.flightNumber,
                notes: b.notes,
              }}
            />
          </div>
        </details>
      ) : null}

      <section className={styles.section} id="historial">
        <h2>Historial</h2>
        <ol className="space-y-2 text-sm" data-testid="booking-events">
          {b.events.map((e, index) => (
            <li key={index} className="border-b border-stone-200 py-3" data-action={e.action}>
              <span className="font-medium">{EVENT_LABELS[e.action]}</span> · {e.actorName} ·{" "}
              <time dateTime={e.occurredAt}>
                {new Intl.DateTimeFormat("es-CR", {
                  dateStyle: "medium",
                  timeStyle: "short",
                  timeZone: actor.property.timezone,
                }).format(new Date(e.occurredAt))}
              </time>
              {e.supplierReference ? ` · Ref. ${e.supplierReference}` : ""}
              {e.reason ? <span className="block text-stone-600">Motivo: {e.reason}</span> : null}
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
