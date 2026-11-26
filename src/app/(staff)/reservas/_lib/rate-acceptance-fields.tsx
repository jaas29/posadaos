"use client";

import { useState, useTransition } from "react";
import { formatMinor } from "@/modules/rates";
import { Button } from "@/ui/button";
import { Field, Select } from "@/ui/field";
import { quoteReservationItem } from "./actions";
import { itemFieldName, type StayItemDraft } from "./stay-items";

export interface RatePlanOption {
  id: string;
  name: string;
  currency: string;
}

export function RateAcceptanceFields({
  item,
  index,
  plans,
  onChange,
}: {
  item: StayItemDraft;
  index: number;
  plans: RatePlanOption[];
  onChange: (patch: Partial<StayItemDraft>) => void;
}) {
  const [pending, startTransition] = useTransition();
  const [feedback, setFeedback] = useState<string>();
  const selected = plans.find((plan) => plan.id === item.ratePlanId);
  if (!plans.length) return null;

  const requestQuote = () => {
    setFeedback(undefined);
    startTransition(async () => {
      const result = await quoteReservationItem({
        ratePlanId: item.ratePlanId,
        roomTypeId: item.roomTypeId,
        arrival: item.arrival,
        departure: item.departure,
        adults: item.adults,
        children: item.children || "0",
      });
      if (result.status !== "ok") {
        setFeedback(result.message);
        onChange({
          acceptedTotalMinor: "",
          acceptedRatePlanRevision: "",
          acceptedPriceAcknowledged: "",
        });
        return;
      }
      if (result.data.outcome !== "quoted") {
        const messages =
          result.data.outcome === "restricted"
            ? result.data.violations.map((entry) => entry.message)
            : result.data.missing.map((entry) => entry.message);
        setFeedback(messages.join(" "));
        onChange({
          acceptedTotalMinor: "",
          acceptedRatePlanRevision: "",
          acceptedPriceAcknowledged: "",
        });
        return;
      }
      onChange({
        acceptedTotalMinor: result.data.total.amountMinor,
        acceptedRatePlanRevision: String(result.data.ratePlanRevision),
        acceptedPriceAcknowledged: "",
      });
    });
  };

  return (
    <div className="col-span-full space-y-2 border-t border-stone-200 pt-3">
      <Field label="Plan de tarifas" htmlFor={`item-${index}-ratePlanId`}>
        <Select
          id={`item-${index}-ratePlanId`}
          name={itemFieldName(index, "ratePlanId")}
          value={item.ratePlanId}
          onChange={(event) => {
            setFeedback(undefined);
            onChange({
              ratePlanId: event.target.value,
              acceptedTotalMinor: "",
              acceptedRatePlanRevision: "",
              acceptedPriceAcknowledged: "",
            });
          }}
        >
          <option value="">Sin tarifa aceptada</option>
          {plans.map((plan) => (
            <option key={plan.id} value={plan.id}>
              {plan.name} · {plan.currency}
            </option>
          ))}
        </Select>
      </Field>
      {selected ? (
        <>
          <input
            type="hidden"
            name={itemFieldName(index, "acceptedTotalMinor")}
            value={item.acceptedTotalMinor}
          />
          <input
            type="hidden"
            name={itemFieldName(index, "acceptedRatePlanRevision")}
            value={item.acceptedRatePlanRevision}
          />
          <Button type="button" variant="secondary" disabled={pending} onClick={requestQuote}>
            {pending ? "Cotizando…" : "Cotizar y revisar total"}
          </Button>
          {item.acceptedTotalMinor && item.acceptedRatePlanRevision ? (
            <div className="space-y-2 rounded-md bg-emerald-50 p-3 text-sm">
              <p>
                Total aceptado:{" "}
                <strong>{formatMinor(item.acceptedTotalMinor, selected.currency)}</strong>
                {" · revisión de tarifa "}
                {item.acceptedRatePlanRevision}. La cotización vence si cambian las tarifas o los
                datos de esta habitación.
              </p>
              <label className="flex items-start gap-2">
                <input
                  type="checkbox"
                  name={itemFieldName(index, "acceptedPriceAcknowledged")}
                  value="si"
                  required
                  defaultChecked={item.acceptedPriceAcknowledged === "si"}
                  className="mt-0.5"
                />
                <span>Acepto este total para esta habitación.</span>
              </label>
            </div>
          ) : null}
          {feedback ? (
            <p role="status" className="text-sm text-amber-800">
              {feedback}
            </p>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
