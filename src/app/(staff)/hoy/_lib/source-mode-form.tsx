"use client";
import { useActionState } from "react";
import { Input, Select } from "@/ui/field";
import { Button } from "@/ui/button";
import type { InventorySource } from "@/modules/cloudbeds/source";
import { setInventorySourceAction } from "./sync-action";

export function SourceModeForm({ source }: { source: InventorySource }) {
  const [state, action, pending] = useActionState(setInventorySourceAction, {
    tone: null,
    message: "",
  });
  return (
    <details className="rounded-lg border border-stone-200 p-3 text-sm">
      <summary className="min-h-11 cursor-pointer py-2">
        Fuente de inventario:{" "}
        {source.mode === "cloudbeds" ? "Cloudbeds (acompañante)" : "PosadaOS (independiente)"}
      </summary>
      <form action={action} className="mt-3 flex flex-col gap-2">
        <input type="hidden" name="revision" value={source.revision} />
        <label>
          Fuente{" "}
          <Select name="mode" defaultValue={source.mode}>
            <option value="posadaos">PosadaOS</option>
            <option value="cloudbeds">Cloudbeds</option>
          </Select>
        </label>
        <label>
          Motivo <Input name="reason" required minLength={3} maxLength={500} />
        </label>
        <label>
          <input type="checkbox" name="reconciled" required /> Confirmé inventario, reservas y
          fuentes externas antes de cambiar el modo. En PosadaOS, las copias Cloudbeds no restringen
          disponibilidad.
        </label>
        <Button disabled={pending} type="submit" className="w-fit">
          {pending ? "Guardando…" : "Guardar fuente"}
        </Button>
        {state.message ? <p role="status">{state.message}</p> : null}
      </form>
    </details>
  );
}
