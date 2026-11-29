"use client";

import {
  useEffect,
  useId,
  useRef,
  useState,
  type InputHTMLAttributes,
  type ReactNode,
} from "react";
import styles from "./settings.module.css";
import { queueEmailTestAction } from "../canales/actions";
import { Alert } from "@/ui/alert";
import { Button } from "@/ui/button";
import { Field, Input, Select, Textarea } from "@/ui/field";
import {
  createPropertyAction,
  removeCurrencyAction,
  removeFactAction,
  saveChannelAccountAction,
  saveFactAction,
  saveRoomAction,
  saveRoomTypeAction,
  setCurrencyAction,
  setStaffActiveAction,
  provisionStaffAction,
  updateProfileAction,
} from "./actions";
import type { ConfigFormState } from "./form-state";
import { useConfigForm, type ConfigAction } from "./use-config-form";

export interface Option {
  value: string;
  label: string;
}

function ConfigAlert({ state, id }: { state: ConfigFormState; id: string }) {
  const summary = useRef<HTMLDivElement>(null);
  const link = useRef<HTMLAnchorElement>(null);
  useEffect(() => {
    if (state.status !== "error") return;
    const field = state.field
      ? summary.current?.closest("form")?.elements.namedItem(state.field)
      : null;
    if (field instanceof HTMLElement && field.id && link.current)
      link.current.href = `#${field.id}`;
    summary.current?.focus();
  }, [state]);
  if (state.status !== "error") return null;
  return (
    <div
      ref={summary}
      tabIndex={-1}
      data-testid="config-outcome"
      data-code={state.code ?? ""}
      id={id}
    >
      <Alert tone="error" title={state.title}>
        <p>{state.message}</p>
        {state.field ? (
          <a
            ref={link}
            className="underline"
            href={`#${id}`}
            onClick={(event) => {
              const field = summary.current?.closest("form")?.elements.namedItem(state.field!);
              if (field instanceof HTMLElement) {
                event.preventDefault();
                field.focus();
              }
            }}
          >
            Revisar el campo indicado
          </a>
        ) : null}
      </Alert>
    </div>
  );
}

function errorProps(state: ConfigFormState, field: string, id: string) {
  const invalid = state.status === "error" && state.field === field;
  return {
    error: invalid ? state.message : undefined,
    control: invalid ? { "aria-invalid": true, "aria-describedby": `${id}-error` } : {},
  };
}

const valueOf = (state: ConfigFormState, name: string, fallback?: string | number | null) =>
  state.values?.[name] ?? (fallback === null || fallback === undefined ? "" : String(fallback));

function TextField({
  state,
  prefix,
  name,
  label,
  hint,
  fallback,
  ...props
}: {
  state: ConfigFormState;
  prefix: string;
  name: string;
  label: string;
  hint?: string;
  fallback?: string | number | null;
} & InputHTMLAttributes<HTMLInputElement>) {
  const id = `${prefix}-${name}`;
  const { error, control } = errorProps(state, name, id);
  return (
    <Field label={label} htmlFor={id} hint={hint} error={error}>
      <Input
        id={id}
        name={name}
        defaultValue={valueOf(state, name, fallback)}
        key={`${id}-${state.values?.[name] ?? ""}`}
        {...control}
        {...props}
      />
    </Field>
  );
}

function SelectField({
  state,
  prefix,
  name,
  label,
  options,
  fallback,
  hint,
}: {
  state: ConfigFormState;
  prefix: string;
  name: string;
  label: string;
  options: Option[];
  fallback?: string;
  hint?: string;
}) {
  const id = `${prefix}-${name}`;
  const { error, control } = errorProps(state, name, id);
  return (
    <Field label={label} htmlFor={id} hint={hint} error={error}>
      <Select
        id={id}
        name={name}
        defaultValue={valueOf(state, name, fallback)}
        key={`${id}-${state.values?.[name] ?? ""}`}
        {...control}
      >
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </Select>
    </Field>
  );
}

function CheckField({
  state,
  prefix,
  name,
  label,
  fallback,
}: {
  state: ConfigFormState;
  prefix: string;
  name: string;
  label: string;
  fallback: boolean;
}) {
  const id = `${prefix}-${name}`;
  const checked = state.values ? state.values[name] === "on" : fallback;
  const { error, control } = errorProps(state, name, id);
  return (
    <div className="space-y-1">
      <div className="flex items-center gap-2">
        <input
          id={id}
          name={name}
          type="checkbox"
          defaultChecked={checked}
          className="size-4 rounded border-stone-400"
          {...control}
        />
        <label htmlFor={id} className="text-sm text-stone-700">
          {label}
        </label>
      </div>
      {error ? (
        <p id={`${id}-error`} className="text-xs text-red-700">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function ConfigForm({
  action,
  label,
  submit,
  pendingLabel = "Guardando…",
  children,
  testId,
  variant = "primary",
  className = "",
}: {
  action: ConfigAction;
  label: string;
  submit: string;
  pendingLabel?: string;
  children: (state: ConfigFormState) => ReactNode;
  testId?: string;
  variant?: "primary" | "secondary";
  className?: string;
}) {
  const { state, formAction, pending, onSubmit } = useConfigForm(action);
  const outcomeId = useId();
  return (
    <form
      action={formAction}
      onSubmit={onSubmit}
      aria-label={label}
      className={`${styles.form} ${className}`}
      aria-busy={pending}
      data-testid={testId}
      noValidate
    >
      <ConfigAlert state={state} id={outcomeId} />
      {children(state)}
      <div className={styles.actions}>
        <Button type="submit" variant={variant} disabled={pending}>
          {pending ? pendingLabel : submit}
        </Button>
      </div>
    </form>
  );
}

const TIMEZONE_HINT = "Zona IANA de la propiedad. Las noches se cuentan en esta zona.";

export function ProfileForm({
  profile,
  currencies,
  timezones,
}: {
  profile: {
    name: string;
    timezone: string;
    defaultCurrency: string;
    checkInTime: string;
    checkOutTime: string;
  };
  currencies: Option[];
  timezones: Option[];
}) {
  return (
    <ConfigForm
      action={updateProfileAction}
      label="Perfil de la propiedad"
      submit="Guardar perfil"
      testId="profile-form"
    >
      {(state) => (
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            state={state}
            prefix="perfil"
            name="name"
            label="Nombre de la propiedad"
            fallback={profile.name}
            required
            maxLength={200}
          />
          <SelectField
            state={state}
            prefix="perfil"
            name="timezone"
            label="Zona horaria"
            options={timezones}
            fallback={profile.timezone}
            hint={TIMEZONE_HINT}
          />
          <SelectField
            state={state}
            prefix="perfil"
            name="defaultCurrency"
            label="Moneda principal"
            options={currencies}
            fallback={profile.defaultCurrency}
            hint="Moneda de las reservas nuevas. Debe estar habilitada abajo."
          />
          <div className="grid grid-cols-2 gap-3">
            <TextField
              state={state}
              prefix="perfil"
              name="checkInTime"
              label="Hora de entrada"
              type="time"
              fallback={profile.checkInTime}
              required
            />
            <TextField
              state={state}
              prefix="perfil"
              name="checkOutTime"
              label="Hora de salida"
              type="time"
              fallback={profile.checkOutTime}
              required
            />
          </div>
        </div>
      )}
    </ConfigForm>
  );
}

export function CurrencyForm() {
  return (
    <ConfigForm
      action={setCurrencyAction}
      label="Habilitar moneda"
      submit="Habilitar moneda"
      testId="currency-form"
      variant="secondary"
    >
      {(state) => (
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            state={state}
            prefix="moneda"
            name="currency"
            label="Código de moneda (ISO)"
            hint="Tres letras, por ejemplo USD, CRC o EUR."
            maxLength={3}
            required
            autoCapitalize="characters"
          />
          <SelectField
            state={state}
            prefix="moneda"
            name="scale"
            label="Decimales"
            fallback="2"
            options={[
              { value: "0", label: "0 (sin decimales)" },
              { value: "1", label: "1" },
              { value: "2", label: "2 (centavos)" },
              { value: "3", label: "3" },
            ]}
            hint="No se puede cambiar cuando la moneda ya tiene movimientos."
          />
        </div>
      )}
    </ConfigForm>
  );
}

export function RemoveCurrencyForm({ currency }: { currency: string }) {
  return (
    <ConfigForm
      action={removeCurrencyAction}
      label={`Quitar moneda ${currency}`}
      submit={`Quitar ${currency}`}
      pendingLabel="Quitando…"
      variant="secondary"
      testId={`remove-currency-${currency}`}
    >
      {() => <input type="hidden" name="currency" value={currency} />}
    </ConfigForm>
  );
}

export function RoomTypeForm({
  type,
}: {
  type?: {
    id: string;
    code: string;
    name: string;
    maxOccupancy: number;
    sortOrder: number;
    active: boolean;
  };
}) {
  const prefix = type ? `tipo-${type.id}` : "tipo-nuevo";
  return (
    <ConfigForm
      action={saveRoomTypeAction}
      label={type ? `Editar tipo ${type.code}` : "Nuevo tipo de habitación"}
      submit={type ? "Guardar tipo" : "Agregar tipo"}
      testId={type ? `room-type-form-${type.code}` : "room-type-new"}
      variant={type ? "secondary" : "primary"}
    >
      {(state) => (
        <>
          {type ? <input type="hidden" name="id" value={type.id} /> : null}
          <div className="grid gap-4 lg:grid-cols-2">
            <TextField
              state={state}
              prefix={prefix}
              name="code"
              label="Código"
              hint="Ej.: STD, FAM"
              fallback={type?.code}
              maxLength={16}
              required
            />
            <TextField
              state={state}
              prefix={prefix}
              name="name"
              label="Nombre del tipo"
              fallback={type?.name}
              maxLength={120}
              required
            />
            <TextField
              state={state}
              prefix={prefix}
              name="maxOccupancy"
              label="Ocupación máxima"
              type="number"
              min={1}
              max={20}
              fallback={type?.maxOccupancy ?? 2}
              required
            />
            <TextField
              state={state}
              prefix={prefix}
              name="sortOrder"
              label="Orden"
              type="number"
              min={0}
              max={9999}
              fallback={type?.sortOrder ?? 0}
            />
          </div>
          {type ? (
            <CheckField
              state={state}
              prefix={prefix}
              name="active"
              label="Tipo activo"
              fallback={type.active}
            />
          ) : null}
        </>
      )}
    </ConfigForm>
  );
}

export function RoomForm({
  roomTypeId,
  typeCode,
  room,
}: {
  roomTypeId: string;
  typeCode: string;
  room?: { id: string; code: string; name: string; sortOrder: number; active: boolean };
}) {
  const prefix = room ? `hab-${room.id}` : `hab-nueva-${roomTypeId}`;
  return (
    <ConfigForm
      action={saveRoomAction}
      label={room ? `Editar habitación ${room.code}` : `Nueva habitación de tipo ${typeCode}`}
      submit={room ? "Guardar" : "Agregar habitación"}
      testId={room ? `room-form-${room.code}` : `room-new-${typeCode}`}
      variant="secondary"
      className="grid gap-4 sm:grid-cols-2"
    >
      {(state) => (
        <>
          <input type="hidden" name="roomTypeId" value={roomTypeId} />
          {room ? <input type="hidden" name="id" value={room.id} /> : null}
          <div className="min-w-0">
            <TextField
              state={state}
              prefix={prefix}
              name="code"
              label="Número"
              fallback={room?.code}
              maxLength={16}
              required
            />
          </div>
          <div className="min-w-0">
            <TextField
              state={state}
              prefix={prefix}
              name="name"
              label="Nombre"
              fallback={room?.name}
              maxLength={120}
              required
            />
          </div>
          <div className="min-w-0">
            <TextField
              state={state}
              prefix={prefix}
              name="sortOrder"
              label="Orden"
              type="number"
              min={0}
              max={9999}
              fallback={room?.sortOrder ?? 0}
            />
          </div>
          {room ? (
            <div className="pb-2">
              <CheckField
                state={state}
                prefix={prefix}
                name="active"
                label="Activa"
                fallback={room.active}
              />
            </div>
          ) : null}
        </>
      )}
    </ConfigForm>
  );
}

export function FactForm({
  fact,
  topics,
}: {
  fact?: { key: string; topic: string; label: string; es: string; en?: string };
  topics: Option[];
}) {
  const prefix = fact ? `dato-${fact.key}` : "dato-nuevo";
  return (
    <ConfigForm
      action={saveFactAction}
      label={fact ? `Editar dato ${fact.label}` : "Nuevo dato del hotel"}
      submit={fact ? "Guardar dato" : "Agregar dato"}
      testId={fact ? `fact-form-${fact.key}` : "fact-new"}
      variant={fact ? "secondary" : "primary"}
    >
      {(state) => {
        const esId = `${prefix}-es`;
        const enId = `${prefix}-en`;
        const es = errorProps(state, "es", esId);
        const en = errorProps(state, "en", enId);
        return (
          <>
            {fact ? <input type="hidden" name="key" value={fact.key} /> : null}
            <div className="grid gap-4 sm:grid-cols-2">
              <SelectField
                state={state}
                prefix={prefix}
                name="topic"
                label="Tema"
                options={topics}
                fallback={fact?.topic ?? "other"}
              />
              <TextField
                state={state}
                prefix={prefix}
                name="label"
                label="Título"
                fallback={fact?.label}
                maxLength={120}
                required
              />
            </div>
            <Field
              label="Texto en español"
              htmlFor={esId}
              error={es.error}
              hint="Lo que el asistente puede repetir a un huésped."
            >
              <Textarea
                id={esId}
                name="es"
                rows={3}
                maxLength={1000}
                required
                defaultValue={valueOf(state, "es", fact?.es)}
                key={`${esId}-${state.values?.es ?? ""}`}
                {...es.control}
              />
            </Field>
            <Field label="Texto en inglés (opcional)" htmlFor={enId} error={en.error}>
              <Textarea
                id={enId}
                name="en"
                rows={2}
                maxLength={1000}
                defaultValue={valueOf(state, "en", fact?.en)}
                key={`${enId}-${state.values?.en ?? ""}`}
                {...en.control}
              />
            </Field>
          </>
        );
      }}
    </ConfigForm>
  );
}

export function RemoveFactForm({ factKey, label }: { factKey: string; label: string }) {
  return (
    <ConfigForm
      action={removeFactAction}
      label={`Quitar dato ${label}`}
      submit="Quitar dato"
      pendingLabel="Quitando…"
      variant="secondary"
      testId={`remove-fact-${factKey}`}
    >
      {() => <input type="hidden" name="key" value={factKey} />}
    </ConfigForm>
  );
}

export function ChannelAccountForm({
  account,
  channels,
}: {
  account?: {
    id: string;
    channel: string;
    provider: string;
    accountRef: string;
    address: string | null;
    senderName: string | null;
    enabled: boolean;
  };
  channels: Option[];
}) {
  const prefix = account ? `cuenta-${account.id}` : "cuenta-nueva";
  return (
    <ConfigForm
      action={saveChannelAccountAction}
      label={account ? `Editar cuenta ${account.accountRef}` : "Nueva cuenta de canal"}
      submit={account ? "Guardar cuenta" : "Agregar cuenta"}
      testId={account ? `channel-form-${account.accountRef}` : "channel-new"}
      variant={account ? "secondary" : "primary"}
    >
      {(state) => (
        <>
          {account ? <input type="hidden" name="id" value={account.id} /> : null}
          <div className="grid gap-4 lg:grid-cols-2">
            <SelectField
              state={state}
              prefix={prefix}
              name="channel"
              label="Canal"
              options={channels}
              fallback={account?.channel ?? "email"}
            />
            <TextField
              state={state}
              prefix={prefix}
              name="provider"
              label="Proveedor"
              hint="Ej.: email, whatsapp"
              fallback={account?.provider ?? "email"}
              maxLength={64}
              required
            />
            <TextField
              state={state}
              prefix={prefix}
              name="accountRef"
              label="Referencia de cuenta"
              hint="Debe coincidir con la variable de entorno del canal."
              fallback={account?.accountRef}
              maxLength={100}
              required
            />
            <TextField
              state={state}
              prefix={prefix}
              name="address"
              label="Correo remitente"
              hint="Obligatorio para correo."
              type="email"
              fallback={account?.address}
              maxLength={320}
            />
            <TextField
              state={state}
              prefix={prefix}
              name="senderName"
              label="Nombre del remitente"
              hint="Opcional para correo. Si lo deja vacío, se usa el nombre de la propiedad."
              fallback={account?.senderName}
              maxLength={120}
            />
          </div>
          {account ? (
            <CheckField
              state={state}
              prefix={prefix}
              name="enabled"
              label="Cuenta activa"
              fallback={account.enabled}
            />
          ) : null}
        </>
      )}
    </ConfigForm>
  );
}

export function EmailTestForm({
  sender,
  initialRequestId,
}: {
  sender: string;
  initialRequestId: string;
}) {
  const [requestId] = useState(initialRequestId);
  return (
    <ConfigForm
      action={queueEmailTestAction}
      label="Correo de prueba"
      submit="Enviar correo de prueba"
      pendingLabel="Poniendo en cola…"
      testId="email-test-form"
    >
      {(state) => (
        <>
          <input type="hidden" name="requestId" value={requestId} />
          <TextField
            state={state}
            prefix="correo-prueba"
            name="recipient"
            label="Destinatario de la prueba"
            type="email"
            fallback={sender}
            maxLength={320}
            hint="Use una dirección propia. El envío se procesa en segundo plano."
          />
        </>
      )}
    </ConfigForm>
  );
}

export function ProvisionForm() {
  return (
    <ConfigForm
      action={provisionStaffAction}
      label="Dar acceso a un miembro del personal"
      submit="Dar acceso"
      testId="provision-form"
    >
      {(state) => (
        <div className="grid gap-4 sm:grid-cols-2">
          <TextField
            state={state}
            prefix="personal"
            name="email"
            label="Correo electrónico"
            type="email"
            autoComplete="off"
            maxLength={254}
            required
          />
          <TextField
            state={state}
            prefix="personal"
            name="displayName"
            label="Nombre visible"
            maxLength={120}
            required
          />
          <SelectField
            state={state}
            prefix="personal"
            name="role"
            label="Rol"
            fallback="reception"
            options={[
              { value: "reception", label: "Recepción" },
              { value: "owner", label: "Propietario/a" },
            ]}
          />
          <TextField
            state={state}
            prefix="personal"
            name="password"
            label="Contraseña inicial (solo usuarios nuevos)"
            type="password"
            autoComplete="new-password"
            minLength={12}
            maxLength={72}
            hint="Mínimo 12 caracteres. Si el correo ya tiene usuario, se vincula sin cambiar su contraseña."
          />
        </div>
      )}
    </ConfigForm>
  );
}

export function StaffActiveForm({
  membershipId,
  name,
  activate,
}: {
  membershipId: string;
  name: string;
  activate: boolean;
}) {
  const [confirming, setConfirming] = useState(false);
  const confirmation = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (confirming) confirmation.current?.focus();
  }, [confirming]);
  if (!activate && !confirming)
    return (
      <Button type="button" variant="secondary" onClick={() => setConfirming(true)}>
        Revocar acceso
      </Button>
    );
  return (
    <div ref={confirmation} tabIndex={-1}>
      {!activate ? (
        <p className="mb-3 text-sm">
          ¿Revocar el acceso de {name}? Perderá el acceso a esta propiedad incluso con su sesión
          abierta.
        </p>
      ) : null}
      <ConfigForm
        action={setStaffActiveAction}
        label={`${activate ? "Reactivar" : "Revocar"} acceso de ${name}`}
        submit={activate ? "Reactivar acceso" : "Confirmar revocación"}
        pendingLabel={activate ? "Reactivando…" : "Revocando…"}
        variant="secondary"
        testId={`staff-${activate ? "reactivate" : "revoke"}-${membershipId}`}
      >
        {() => (
          <>
            <input type="hidden" name="membershipId" value={membershipId} />
            <input type="hidden" name="active" value={activate ? "true" : "false"} />
          </>
        )}
      </ConfigForm>
      {!activate ? (
        <Button type="button" variant="ghost" onClick={() => setConfirming(false)}>
          Conservar acceso
        </Button>
      ) : null}
    </div>
  );
}

export function NewPropertyForm({ timezones }: { timezones: Option[] }) {
  return (
    <ConfigForm
      action={createPropertyAction}
      label="Crear propiedad"
      submit="Crear propiedad"
      pendingLabel="Creando…"
      testId="new-property-form"
    >
      {(state) => (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            <TextField
              state={state}
              prefix="nueva"
              name="name"
              label="Nombre de la propiedad"
              maxLength={200}
              required
            />
            <TextField
              state={state}
              prefix="nueva"
              name="slug"
              label="Identificador"
              hint="2 a 64 letras minúsculas, números o guiones. Ej.: posada-ejemplo"
              maxLength={64}
              required
            />
            <SelectField
              state={state}
              prefix="nueva"
              name="timezone"
              label="Zona horaria"
              options={timezones}
              fallback="America/Costa_Rica"
              hint={TIMEZONE_HINT}
            />
            <TextField
              state={state}
              prefix="nueva"
              name="ownerDisplayName"
              label="Su nombre visible en esta propiedad"
              maxLength={120}
              required
            />
            <TextField
              state={state}
              prefix="nueva"
              name="defaultCurrency"
              label="Moneda principal (ISO)"
              hint="Tres letras, por ejemplo USD o CRC."
              maxLength={3}
              required
            />
            <SelectField
              state={state}
              prefix="nueva"
              name="scale"
              label="Decimales de la moneda"
              fallback="2"
              options={[
                { value: "0", label: "0 (sin decimales)" },
                { value: "1", label: "1" },
                { value: "2", label: "2 (centavos)" },
                { value: "3", label: "3" },
              ]}
            />
            <TextField
              state={state}
              prefix="nueva"
              name="checkInTime"
              label="Hora de entrada"
              type="time"
              fallback="15:00"
              required
            />
            <TextField
              state={state}
              prefix="nueva"
              name="checkOutTime"
              label="Hora de salida"
              type="time"
              fallback="11:00"
              required
            />
          </div>
          <CheckField
            state={state}
            prefix="nueva"
            name="isFixture"
            label="Propiedad de demostración (datos ficticios)"
            fallback={false}
          />
        </>
      )}
    </ConfigForm>
  );
}
