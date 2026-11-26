import { describe, expect, it } from "vitest";
import { bookingPrefill, taskPrefill } from "@/app/(staff)/_lib/proposal-prefill";
const types = [{ id: "current-type", maxOccupancy: 3 }];
const plans = [{ id: "current-plan" }];
const valid = {
  llegada: "2030-01-01",
  salida: "2030-01-03",
  tipo: "current-type",
  plan: "current-plan",
  adultos: "2",
  ninos: "1",
};
describe("untrusted assistant proposal URLs", () => {
  it("accepts scoped catalog dates/counts without carrying a suggested price", () => {
    expect(
      bookingPrefill(
        { ...valid, acceptedTotalMinor: "1", acceptedRatePlanRevision: "9" },
        types,
        plans,
      ),
    ).toEqual({
      arrival: valid.llegada,
      departure: valid.salida,
      roomTypeId: valid.tipo,
      ratePlanId: valid.plan,
      adults: "2",
      children: "1",
    });
  });
  it.each([
    { tipo: "other-property" },
    { plan: "other-property" },
    { llegada: "2030-02-30" },
    { salida: "2029-12-31" },
    { salida: "2032-01-01" },
    { adultos: "0" },
    { ninos: "-1" },
    { ninos: "2" },
    { llegada: [valid.llegada, "2029-01-01"] },
  ])("discards invalid booking prefill %j", (patch) => {
    expect(bookingPrefill({ ...valid, ...patch }, types, plans)).toBeUndefined();
  });
  it("validates task defaults independently and refuses other-property rooms/control text", () => {
    expect(
      taskPrefill(
        {
          habitacion: "room",
          tipo: "cleaning",
          titulo: "Limpieza para R-1234",
          fecha: "2030-01-02",
        },
        [{ id: "room" }],
      ),
    ).toMatchObject({
      roomId: "room",
      kind: "cleaning",
      title: "Limpieza para R-1234",
      dueDate: "2030-01-02",
    });
    expect(
      taskPrefill(
        { habitacion: "foreign", titulo: "\u0000", fecha: "2030-02-30", tipo: "injected" },
        [{ id: "room" }],
      ),
    ).toEqual({ roomId: undefined, kind: "cleaning", title: undefined, dueDate: undefined });
  });
});
