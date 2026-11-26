import { isLocalDate, nightsBetween } from "@/contracts/dates";

type Query = Record<string, string | string[] | undefined>;
const one = (q: Query, key: string) => (typeof q[key] === "string" ? q[key] : undefined);

/** URLs are untrusted suggestions: accept only current-property catalog IDs, never prices. */
export function bookingPrefill(
  q: Query,
  types: { id: string; maxOccupancy: number }[],
  plans: { id: string }[],
) {
  const arrival = one(q, "llegada");
  const departure = one(q, "salida");
  const type = types.find((t) => t.id === one(q, "tipo"));
  const plan = plans.find((p) => p.id === one(q, "plan"));
  const adults = one(q, "adultos") ?? "2";
  const children = one(q, "ninos") ?? "0";
  if (
    !arrival ||
    !departure ||
    !isLocalDate(arrival) ||
    !isLocalDate(departure) ||
    departure <= arrival ||
    nightsBetween(arrival, departure) > 366 ||
    !type ||
    !plan ||
    !/^[1-9]\d?$/.test(adults) ||
    !/^\d{1,2}$/.test(children) ||
    Number(adults) + Number(children) > type.maxOccupancy
  )
    return undefined;
  return { arrival, departure, roomTypeId: type.id, ratePlanId: plan.id, adults, children };
}

export function taskPrefill(q: Query, rooms: { id: string }[]) {
  const title = one(q, "titulo")?.trim();
  const dueDate = one(q, "fecha");
  return {
    roomId: rooms.find((r) => r.id === one(q, "habitacion"))?.id,
    kind: one(q, "tipo") === "maintenance" ? ("maintenance" as const) : ("cleaning" as const),
    title: title && title.length <= 200 && !/[\u0000-\u001f]/.test(title) ? title : undefined,
    dueDate: dueDate && isLocalDate(dueDate) ? dueDate : undefined,
  };
}
