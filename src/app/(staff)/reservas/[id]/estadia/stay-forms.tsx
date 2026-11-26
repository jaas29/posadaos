"use client";
import { RecordOutcome } from "../../_components/record-outcome";
import styles from "../../_components/records.module.css";

import { useState } from "react";
import type { FolioBalance, SettlementState, StayRoomStatus } from "@/modules/reservations";
import { Alert } from "@/ui/alert";
import { Button } from "@/ui/button";
import { Field, Input, Textarea } from "@/ui/field";
import { OutcomeAlert } from "../../_lib/outcome-alert";
import { useWorkspaceForm } from "../../_lib/use-workspace-form";
import {
  checkInAction,
  checkOutAction,
  reservationGuestAction,
  type StayFormState,
} from "./actions";
import { formatMoney, READINESS_LABELS, SETTLEMENT_LABELS } from "./stay-format";

type Common = { reservationId: string; revision: number; idempotencyKey: string };

function useStayForm(action: typeof checkInAction, revision: number) {
  const form = useWorkspaceForm(action as never, { status: "idle" });
  const [expectedRevision, setExpectedRevision] = useState(revision);
  return { ...form, state: form.state as StayFormState, expectedRevision, setExpectedRevision };
}

function Hidden({
  c,
  expectedRevision,
  state,
}: {
  c: Common;
  expectedRevision: number;
  state: StayFormState;
}) {
  return (
    <>
      <input type="hidden" name="reservationId" value={c.reservationId} />
      <input type="hidden" name="expectedRevision" value={expectedRevision} />
      <input type="hidden" name="idempotencyKey" value={state.idempotencyKey ?? c.idempotencyKey} />
    </>
  );
}

function Outcome({
  state,
  c,
  expectedRevision,
  setExpectedRevision,
}: {
  state: StayFormState;
  c: Common;
  expectedRevision: number;
  setExpectedRevision: (n: number) => void;
}) {
  return (
    <RecordOutcome state={state} data-testid="stay-outcome" data-code={state.code ?? ""}>
      {state.decision ? (
        <Alert tone="error" title="Se requiere una decisión">
          {state.decision.message}
        </Alert>
      ) : (
        <OutcomeAlert
          state={state}
          reservationId={c.reservationId}
          expectedRevision={expectedRevision}
          onAdoptRevision={setExpectedRevision}
        />
      )}
    </RecordOutcome>
  );
}

export function CheckInForm({
  common: c,
  rooms,
  roomCodes,
  blockers,
}: {
  common: Common;
  rooms: StayRoomStatus[];
  roomCodes: Record<string, string>;
  /** Spanish reasons the check-in cannot proceed at all (dates/assignment). */
  blockers: string[];
}) {
  const { state, formAction, pending, onSubmit, expectedRevision, setExpectedRevision } =
    useStayForm(checkInAction, c.revision);
  const needsDecision = rooms.filter(
    (r) => r.roomId && (r.readiness === "dirty" || r.readiness === "unknown"),
  );
  const outOfService = rooms.filter((r) => r.readiness === "out_of_service");
  const [accepted, setAccepted] = useState<Record<string, boolean>>(() =>
    Object.fromEntries(
      needsDecision.map((r) => [r.roomId!, state.values?.[`accept.${r.roomId}`] === "si"]),
    ),
  );
  const anyAccepted = Object.values(accepted).some(Boolean);
  const blocked = blockers.length > 0 || outOfService.length > 0;

  return (
    <form
      action={formAction}
      onSubmit={onSubmit}
      className={`${styles.form} space-y-3`}
      aria-labelledby="check-in-heading"
    >
      <Hidden c={c} expectedRevision={expectedRevision} state={state} />
      <h2 id="check-in-heading" className="text-sm font-semibold">
        Registrar entrada (check-in)
      </h2>
      <Outcome
        state={state}
        c={c}
        expectedRevision={expectedRevision}
        setExpectedRevision={setExpectedRevision}
      />
      {blockers.map((b) => (
        <p key={b} className="text-sm text-red-700" data-testid="check-in-blocker">
          {b}
        </p>
      ))}
      <ul className="space-y-1 text-sm" data-testid="room-readiness">
        {rooms.map((r) => (
          <li
            key={`${r.stayItemId}:${r.roomId}`}
            data-room={r.roomId ? roomCodes[r.roomId] : ""}
            data-readiness={r.readiness ?? ""}
          >
            <span className="font-medium">
              {r.roomId ? (roomCodes[r.roomId] ?? "?") : "Sin asignar"}
            </span>
            : {r.readiness ? READINESS_LABELS[r.readiness] : "—"}
          </li>
        ))}
      </ul>
      {outOfService.length ? (
        <p className="text-sm text-red-700">
          Una habitación asignada está fuera de servicio: mueva la estadía a otra habitación antes
          de registrar la entrada.
        </p>
      ) : null}
      {needsDecision.length ? (
        <fieldset className="space-y-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm">
          <legend className="px-1 font-medium">
            Decisión sobre la preparación de la habitación
          </legend>
          <p className="text-xs text-amber-900">
            No hay un registro de limpieza que confirme que la habitación está lista. Registrar la
            entrada requiere una decisión explícita por habitación (política provisional, pendiente
            de confirmar con el hotel).
          </p>
          {needsDecision.map((r) => (
            <label key={r.roomId} className="flex items-start gap-2">
              <input
                type="checkbox"
                name={`accept.${r.roomId}`}
                value="si"
                checked={accepted[r.roomId!] ?? false}
                onChange={(e) => setAccepted({ ...accepted, [r.roomId!]: e.target.checked })}
                className="mt-0.5"
              />
              <span>
                Registrar la entrada en {roomCodes[r.roomId!] ?? "la habitación"} aunque esté «
                {READINESS_LABELS[r.readiness!].toLowerCase()}»
              </span>
            </label>
          ))}
        </fieldset>
      ) : null}
      <Field
        label="Motivo de la decisión"
        htmlFor="check-in-reason"
        hint={
          needsDecision.length ? "Obligatorio si acepta una habitación sin confirmar." : "Opcional."
        }
        error={state.field === "reason" ? state.message : undefined}
      >
        <Textarea
          id="check-in-reason"
          name="reason"
          rows={2}
          maxLength={1000}
          required={anyAccepted}
          defaultValue={state.values?.reason}
        />
      </Field>
      <Button type="submit" disabled={pending || blocked}>
        {pending ? "Registrando…" : "Registrar entrada"}
      </Button>
    </form>
  );
}

export function CheckOutForm({
  common: c,
  folios,
  settlement,
  canOverride,
  earlyDeparture,
}: {
  common: Common;
  folios: FolioBalance[] | null;
  settlement: SettlementState;
  canOverride: boolean;
  earlyDeparture: boolean;
}) {
  const { state, formAction, pending, onSubmit, expectedRevision, setExpectedRevision } =
    useStayForm(checkOutAction as never, c.revision);
  const [decided, setDecided] = useState(
    state.values?.settlement === "override" || state.values?.settlement === "acknowledge_credit",
  );
  const decision =
    settlement === "outstanding"
      ? "override"
      : settlement === "credit"
        ? "acknowledge_credit"
        : null;
  const blocked =
    earlyDeparture ||
    settlement === "unknown" ||
    (settlement === "outstanding" && !canOverride) ||
    (decision !== null && !decided);

  return (
    <form
      action={formAction}
      onSubmit={onSubmit}
      className={`${styles.form} space-y-3`}
      aria-labelledby="check-out-heading"
    >
      <Hidden c={c} expectedRevision={expectedRevision} state={state} />
      {folios?.map((f) => (
        <input key={f.folioId} type="hidden" name={`folio.${f.folioId}`} value={f.revision} />
      ))}
      <h2 id="check-out-heading" className="text-sm font-semibold">
        Registrar salida (check-out)
      </h2>
      <Outcome
        state={state}
        c={c}
        expectedRevision={expectedRevision}
        setExpectedRevision={setExpectedRevision}
      />
      <div className="text-sm" data-testid="checkout-balance" data-settlement={settlement}>
        <p className="font-medium">{SETTLEMENT_LABELS[settlement]}</p>
        {folios === null ? (
          <p className="text-stone-600">
            El módulo de finanzas no ha confirmado un saldo conciliado para esta reserva. La salida
            no se puede registrar todavía y no se asume saldo cero.
          </p>
        ) : (
          <ul className="mt-1">
            {folios.map((f) => (
              <li key={f.folioId} data-currency={f.balance.currency}>
                Folio {f.balance.currency}: {formatMoney(f.balance)}{" "}
                {BigInt(f.balance.amountMinor) > 0n
                  ? "(pendiente)"
                  : BigInt(f.balance.amountMinor) < 0n
                    ? "(a favor del huésped)"
                    : ""}
              </li>
            ))}
          </ul>
        )}
      </div>
      {earlyDeparture ? (
        <p className="text-sm text-red-700">
          La salida prevista es posterior a hoy. La salida anticipada aún no está disponible:
          primero debe modificarse la fecha de salida (pendiente).
        </p>
      ) : null}
      {settlement === "outstanding" && !canOverride ? (
        <p className="text-sm text-red-700">
          Hay saldo pendiente. Cobre el saldo en el folio o solicite a un propietario/a que autorice
          la salida; su usuario no puede autorizarla.
        </p>
      ) : null}
      {decision && (settlement !== "outstanding" || canOverride) ? (
        <label className="flex items-start gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm">
          <input
            type="checkbox"
            name="settlement"
            value={decision}
            checked={decided}
            onChange={(e) => setDecided(e.target.checked)}
            className="mt-0.5"
          />
          <span>
            {decision === "override"
              ? "Autorizo la salida con saldo pendiente. Queda registrado con mi usuario y motivo."
              : "Confirmo la salida con crédito a favor del huésped. No se emite ningún reembolso automático."}
          </span>
        </label>
      ) : null}
      <Field
        label="Motivo"
        htmlFor="check-out-reason"
        hint={decision ? "Obligatorio para registrar la decisión." : "Opcional."}
        error={state.field === "reason" ? state.message : undefined}
      >
        <Textarea
          id="check-out-reason"
          name="reason"
          rows={2}
          maxLength={1000}
          required={decided}
          defaultValue={state.values?.reason}
        />
      </Field>
      <Button type="submit" disabled={pending || blocked}>
        {pending ? "Registrando…" : "Registrar salida"}
      </Button>
    </form>
  );
}

export function GuestLinkForm({
  common: c,
  guestId,
  linked,
  label,
}: {
  common: Common;
  guestId: string;
  linked: boolean;
  label: string;
}) {
  const { state, formAction, pending, onSubmit, expectedRevision, setExpectedRevision } =
    useStayForm(reservationGuestAction as never, c.revision);
  return (
    <form action={formAction} onSubmit={onSubmit} className="flex flex-wrap items-end gap-2">
      <Hidden c={c} expectedRevision={expectedRevision} state={state} />
      <input type="hidden" name="guestId" value={guestId} />
      <input type="hidden" name="linked" value={linked ? "si" : "no"} />
      <label className="text-xs">
        <span className="block text-stone-600">Motivo</span>
        <Input
          name="reason"
          required
          maxLength={1000}
          className="w-full sm:w-56"
          aria-label={`Motivo: ${label}`}
        />
      </label>
      <Button type="submit" variant="secondary" disabled={pending}>
        {label}
      </Button>
      <div className="w-full">
        <Outcome
          state={state}
          c={c}
          expectedRevision={expectedRevision}
          setExpectedRevision={setExpectedRevision}
        />
      </div>
    </form>
  );
}
