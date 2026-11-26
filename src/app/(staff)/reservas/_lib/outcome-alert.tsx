"use client";

import { formatLocalDate, isLocalDate } from "@/contracts/dates";
import { Alert } from "@/ui/alert";
import { Button } from "@/ui/button";
import { shortageDetails, TONE_TITLES, type WorkspaceFormState } from "./form-state";

/** Spanish outcome of the last submission; live region so screen readers announce it. */
export function OutcomeAlert({
  state,
  typeName,
  expectedRevision,
  onAdoptRevision,
  reservationId,
}: {
  state: WorkspaceFormState;
  typeName?: (id: string) => string;
  expectedRevision?: number;
  onAdoptRevision?: (revision: number) => void;
  reservationId?: string;
}) {
  if (state.status !== "error" || !state.tone) return null;
  const shortages = state.tone === "conflict" ? shortageDetails(state.details) : [];
  const adopted = state.currentRevision !== undefined && expectedRevision === state.currentRevision;

  return (
    <div data-testid="form-outcome" data-tone={state.tone} data-code={state.code}>
      <Alert tone="error" title={TONE_TITLES[state.tone]}>
        <p>{state.message}</p>
        {state.itemIndex !== undefined && state.tone !== "validation" ? (
          <p className="mt-1">Afecta la habitación {state.itemIndex + 1}.</p>
        ) : null}
        {shortages.length ? (
          <ul className="mt-2 list-disc pl-5" data-testid="shortage-list">
            {shortages.map((s) => (
              <li key={`${s.roomTypeId}:${s.night}`}>
                {typeName && s.roomTypeId ? `${typeName(s.roomTypeId)}: ` : ""}
                noche del {isLocalDate(s.night) ? formatLocalDate(s.night) : s.night} — disponibles{" "}
                {s.available}, solicitadas {s.requested}
              </li>
            ))}
          </ul>
        ) : null}
        {state.tone === "stale" ? (
          <div className="mt-2 space-y-2" data-testid="stale-revision">
            <p>
              {state.currentRevision !== undefined
                ? `Usted editaba la revisión ${state.values?.expectedRevision ?? "?"}; la revisión actual es ${state.currentRevision}.`
                : "No se pudo leer la revisión actual."}{" "}
              Sus datos siguen en el formulario y no se guardó nada.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              {reservationId ? (
                <a
                  href={`/reservas/${reservationId}`}
                  target="_blank"
                  rel="noreferrer"
                  className="underline"
                >
                  Ver los datos actuales (pestaña nueva)
                </a>
              ) : null}
              {onAdoptRevision && state.currentRevision !== undefined ? (
                adopted ? (
                  <span className="font-medium">
                    Se usará la revisión {state.currentRevision}. Revise sus datos y vuelva a
                    guardar.
                  </span>
                ) : (
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => onAdoptRevision(state.currentRevision!)}
                  >
                    Aplicar mis datos sobre la revisión {state.currentRevision}
                  </Button>
                )
              ) : null}
            </div>
          </div>
        ) : null}
      </Alert>
    </div>
  );
}
