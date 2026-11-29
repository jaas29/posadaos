"use client";

import { useActionState } from "react";
import { Alert } from "@/ui/alert";
import { Button } from "@/ui/button";
import { prepareCutoverAction, type CutoverFormState } from "./actions";

const CUTOVER_SKIPS = {
  salida_hoy: "Salida hoy, sin noches pendientes",
  sin_mapeo: "Habitación sin mapeo",
  referencia_ambigua: "Referencia ambigua",
  ya_vinculada_a_otra: "Código vinculado a otra reserva",
  requiere_conciliacion: "Código encontrado y espejo directo existente",
  diferencias_nestiz: "Fechas, habitaciones o estado distintos en Nestiz",
  ya_vinculada: "Ya vinculada a Nestiz",
  ya_reflejada: "Ya reflejada",
  en_proceso: "Espejo solicitado anteriormente. Revise el estado de los envíos",
} as const;

const initial: CutoverFormState = {};

export function CutoverForm() {
  const [{ result, error }, action, pending] = useActionState(prepareCutoverAction, initial);
  const toMatch = result?.counts.vincular ?? 0;
  const toMirror = result?.counts.reflejar ?? 0;
  const skips = Object.entries(CUTOVER_SKIPS)
    .map(([code, label]) => ({ label, count: result?.counts[code] ?? 0 }))
    .filter(({ count }) => count > 0);
  return (
    <form action={action} className="space-y-3">
      {error ? <Alert tone="error">{error}</Alert> : null}
      {result ? (
        <>
          {result.changed ? (
            <Alert title="La vista previa cambió">Revise los recuentos antes de aplicar.</Alert>
          ) : null}
          {result.applied ? (
            <Alert tone="success" title="Preparación registrada">
              {toMatch} vinculadas. {result.queued} trabajos de espejo en cola. Nestiz publicará
              tarifas y restricciones en el siguiente ciclo del trabajador.
            </Alert>
          ) : null}
          <dl className="grid grid-cols-[1fr_auto] gap-x-4 gap-y-1 text-sm">
            <dt>{result.applied ? "Vinculadas" : "Por vincular"}</dt>
            <dd>{toMatch}</dd>
            <dt>{result.applied ? "Reservas enviadas a la cola" : "Por reflejar"}</dt>
            <dd>{toMirror}</dd>
            <dt>Omitidas</dt>
            <dd>{skips.reduce((sum, row) => sum + row.count, 0)}</dd>
          </dl>
          {skips.length ? (
            <ul className="list-disc space-y-1 pl-5 text-sm">
              {skips.map(({ count, label }) => (
                <li key={label}>
                  {count} · {label}
                </li>
              ))}
            </ul>
          ) : null}
          <input type="hidden" name="token" value={result.token} />
        </>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" name="intent" value="preview" disabled={pending}>
          {result ? "Actualizar vista previa" : "Ver vista previa"}
        </Button>
        {result && !result.applied && toMatch + toMirror > 0 ? (
          <Button type="submit" name="intent" value="apply" variant="primary" disabled={pending}>
            Aplicar en modo prueba
          </Button>
        ) : null}
      </div>
      {pending ? (
        <p role="status" className="text-sm">
          Consultando Nestiz…
        </p>
      ) : null}
    </form>
  );
}
