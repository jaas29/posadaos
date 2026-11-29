"use client";

import { useRef } from "react";
import type { RoomTypeWithRooms } from "@/modules/property";
import { Button, buttonClass } from "@/ui/button";
import { Field, Input, Select } from "@/ui/field";
import { emptyDraft, itemFieldName, MAX_ITEMS, type StayItemDraft } from "./stay-items";
import { RateAcceptanceFields, type RatePlanOption } from "./rate-acceptance-fields";

/**
 * Editable list of stay items (one per room) with visible add/remove controls. Retained
 * items keep their ID in a hidden field; new items have none.
 */
export function StayItemsEditor({
  disabled,
  items,
  onChange,
  roomTypes,
  ratePlans = [],
  allowRoomSelection,
  errorItem,
  errorField,
  errorMessage,
  removalNote,
}: {
  disabled: boolean;
  items: StayItemDraft[];
  onChange: (items: StayItemDraft[]) => void;
  roomTypes: RoomTypeWithRooms[];
  ratePlans?: RatePlanOption[];
  /** New items may name a room; retained items change rooms through «Asignar o mover». */
  allowRoomSelection: (item: StayItemDraft) => boolean;
  errorItem?: number;
  errorField?: string;
  errorMessage?: string;
  removalNote?: string;
}) {
  const addButton = useRef<HTMLButtonElement>(null);
  const update = (index: number, patch: Partial<StayItemDraft>) =>
    onChange(
      items.map((item, i) => {
        if (i !== index) return item;
        const priceBasisChanged =
          (patch.roomTypeId !== undefined && patch.roomTypeId !== item.roomTypeId) ||
          (patch.arrival !== undefined && patch.arrival !== item.arrival) ||
          (patch.departure !== undefined && patch.departure !== item.departure) ||
          (patch.adults !== undefined && patch.adults !== item.adults) ||
          (patch.children !== undefined && patch.children !== item.children) ||
          (patch.ratePlanId !== undefined && patch.ratePlanId !== item.ratePlanId);
        return {
          ...item,
          ...patch,
          ...(priceBasisChanged
            ? {
                acceptedTotalMinor: "",
                acceptedRatePlanRevision: "",
                acceptedPriceAcknowledged: "",
              }
            : {}),
        };
      }),
    );

  const add = () => {
    const last = items[items.length - 1];
    onChange([
      ...items,
      emptyDraft({
        roomTypeId: roomTypes[0]?.id ?? "",
        arrival: last?.arrival ?? "",
        departure: last?.departure ?? "",
      }),
    ]);
  };
  const remove = (index: number) => {
    onChange(items.filter((_, i) => i !== index));
    addButton.current?.focus();
  };

  return (
    <div className="space-y-3">
      {items.map((item, index) => {
        const id = (field: string) => `item-${index}-${field}`;
        const errorFor = (field: string) =>
          errorItem === index && errorField === field ? errorMessage : undefined;
        const type = roomTypes.find((t) => t.id === item.roomTypeId);
        const legend = `Habitación ${index + 1}`;
        return (
          <fieldset
            key={index}
            disabled={disabled}
            className="grid grid-cols-1 gap-4 rounded-lg border border-stone-200 bg-white p-5 sm:grid-cols-2 xl:grid-cols-4"
            aria-describedby={errorItem === index ? `item-${index}-status` : undefined}
            data-testid={`stay-item-${index}`}
          >
            <legend className="px-1 text-sm font-semibold">
              {legend}
              {item.id ? (
                <span className="ml-2 text-xs font-normal text-stone-500">existente</span>
              ) : (
                <span className="ml-2 text-xs font-normal text-stone-500">nueva</span>
              )}
            </legend>
            <input type="hidden" name={itemFieldName(index, "id")} value={item.id} />
            {errorItem === index && !errorField ? (
              <p id={`item-${index}-status`} className="col-span-full text-sm text-red-700">
                {errorMessage}
              </p>
            ) : null}
            <Field label="Llegada" htmlFor={id("arrival")} error={errorFor("arrival")}>
              <Input
                id={id("arrival")}
                name={itemFieldName(index, "arrival")}
                type="date"
                required
                value={item.arrival}
                aria-invalid={Boolean(errorFor("arrival")) || undefined}
                onChange={(e) => update(index, { arrival: e.target.value })}
              />
            </Field>
            <Field label="Salida" htmlFor={id("departure")} error={errorFor("departure")}>
              <Input
                id={id("departure")}
                name={itemFieldName(index, "departure")}
                type="date"
                required
                value={item.departure}
                aria-invalid={Boolean(errorFor("departure")) || undefined}
                onChange={(e) => update(index, { departure: e.target.value })}
              />
            </Field>
            <Field label="Adultos" htmlFor={id("adults")} error={errorFor("adults")}>
              <Input
                id={id("adults")}
                name={itemFieldName(index, "adults")}
                type="number"
                min={1}
                max={20}
                required
                value={item.adults}
                onChange={(e) => update(index, { adults: e.target.value })}
              />
            </Field>
            <Field label="Niños" htmlFor={id("children")} error={errorFor("children")}>
              <Input
                id={id("children")}
                name={itemFieldName(index, "children")}
                type="number"
                min={0}
                max={20}
                value={item.children}
                onChange={(e) => update(index, { children: e.target.value })}
              />
            </Field>
            <div className="sm:col-span-2">
              <Field
                label="Tipo de habitación"
                htmlFor={id("roomTypeId")}
                error={errorFor("roomTypeId")}
              >
                <Select
                  id={id("roomTypeId")}
                  name={itemFieldName(index, "roomTypeId")}
                  value={item.roomTypeId}
                  onChange={(e) => update(index, { roomTypeId: e.target.value, roomId: "" })}
                >
                  {roomTypes.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} (máx. {t.maxOccupancy})
                    </option>
                  ))}
                </Select>
              </Field>
            </div>
            {allowRoomSelection(item) ? (
              <div className="sm:col-span-2">
                <Field
                  label="Habitación"
                  htmlFor={id("roomId")}
                  hint="Opcional: puede asignarse después."
                  error={errorFor("roomId")}
                >
                  <Select
                    id={id("roomId")}
                    name={itemFieldName(index, "roomId")}
                    value={item.roomId}
                    onChange={(e) => update(index, { roomId: e.target.value })}
                  >
                    <option value="">Sin asignar</option>
                    {type?.rooms.map((room) => (
                      <option key={room.id} value={room.id}>
                        {room.code} · {room.name}
                      </option>
                    ))}
                  </Select>
                </Field>
              </div>
            ) : (
              <div className="text-xs text-stone-500 sm:col-span-2 sm:pt-6">
                La habitación física se cambia con «Asignar o mover».
                <input type="hidden" name={itemFieldName(index, "roomId")} value="" />
              </div>
            )}
            {ratePlans.length ? (
              <RateAcceptanceFields
                key={`${item.roomTypeId}:${item.arrival}:${item.departure}:${item.adults}:${item.children}:${item.ratePlanId}`}
                item={item}
                index={index}
                plans={ratePlans}
                onChange={(patch) => update(index, patch)}
              />
            ) : null}
            {items.length > 1 ? (
              <div className="col-span-full">
                <Button
                  type="button"
                  variant="ghost"
                  className="text-red-700"
                  onClick={() => remove(index)}
                >
                  Quitar {legend.toLowerCase()}
                </Button>
                {item.id && removalNote ? (
                  <span className="ml-2 text-xs text-stone-500">{removalNote}</span>
                ) : null}
              </div>
            ) : null}
          </fieldset>
        );
      })}
      <button
        ref={addButton}
        type="button"
        className={buttonClass("secondary")}
        onClick={add}
        disabled={disabled || items.length >= MAX_ITEMS}
      >
        Agregar otra habitación
      </button>
      {items.length >= MAX_ITEMS ? (
        <p className="text-xs text-stone-500">Máximo {MAX_ITEMS} habitaciones por reserva.</p>
      ) : null}
    </div>
  );
}
