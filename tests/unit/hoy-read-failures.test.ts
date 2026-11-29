import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { localToday, addDays } from "@/contracts/dates";
import { isMirrorStale } from "@/app/(staff)/hoy/_lib/read-health";
const state = vi.hoisted(() => ({
  financeFails: true,
  inboxFails: true,
  boardFails: true,
  mirrorFails: true,
  companion: true,
}));
const failure = {
  status: "retryable_failure",
  code: "fictional_outage",
  message: "No se pudo leer.",
  correlationId: "fictional",
} as const;
vi.mock("@/platform/supabase/server", () => ({
  createUserClient: async () => ({
    rpc: async (name: string) => ({
      data: name === "list_recent_direct_bookings" ? [] : { open_conflicts: 0 },
      error: null,
    }),
  }),
}));
vi.mock("@/app/(staff)/hoy/_lib/source-mode-form", () => ({ SourceModeForm: () => null }));
vi.mock("@/app/(staff)/hoy/_lib/cloudbeds-sync", () => ({ CloudbedsSync: () => null }));
vi.mock("@/app/(staff)/folios/_lib/services", () => ({
  requireFinanceStaff: async () => {
    const today = localToday("America/Costa_Rica");
    return {
      actor: {
        displayName: "Fictional Reception",
        permissions: new Set(["reservations.view", "operations.manage", "messages.view"]),
        property: { id: "fictional", timezone: "America/Costa_Rica", defaultCurrency: "CRC" },
      },
      reservations: {
        getCalendarDisplay: async () => ({
          status: "ok",
          data: {
            inventorySource: state.companion ? "cloudbeds" : "posadaos",
            range: { from: today, to: addDays(today, 1) },
            nights: [today],
            roomTypes: [
              {
                id: "type",
                name: "Fictional",
                rooms: [{ id: "room", code: "101", name: "101" }],
                availability: {},
              },
            ],
            entries: [
              {
                stayItemId: "stay",
                reservationId: "res",
                code: "F",
                guestName: "Fictional Guest",
                roomTypeId: "type",
                roomId: "room",
                arrival: today,
                departure: addDays(today, 1),
                stayArrival: today,
                stayDeparture: addDays(today, 1),
                adults: 1,
                children: 0,
                status: "confirmed",
              },
            ],
          },
        }),
      },
      finance: {
        getReservationFinancialSummary: async () =>
          state.financeFails ? failure : { status: "ok", data: { folios: [] } },
      },
    };
  },
}));
vi.mock("@/app/(staff)/operaciones/_lib/services", () => ({
  requireOperationsStaff: async () => ({
    operations: {
      readRoomBoard: async () =>
        state.boardFails
          ? failure
          : { status: "ok", data: [{ roomId: "room", readiness: "clean" }] },
    },
  }),
}));
vi.mock("@/app/(staff)/mensajes/_lib/services", () => ({
  requireMessagingStaff: async () => ({
    messaging: {
      listThreadsAwaitingReplyPage: async () =>
        state.inboxFails
          ? failure
          : { status: "ok", data: { threads: [], total: 0, completeness: "complete" } },
    },
  }),
}));
vi.mock("@/modules/cloudbeds", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/modules/cloudbeds")>();
  return {
    ...actual,
    readInventorySource: async () => ({
      status: "ok",
      data: { mode: state.companion ? "cloudbeds" : "posadaos", revision: 1 },
    }),
    createCloudbedsService: () => ({
      config: { state: "off" },
      listMirror: async () =>
        state.mirrorFails
          ? failure
          : { status: "ok", data: [{ roomId: "room", readiness: "clean" }] },
      getSyncStatus: async () => ({ status: "ok", data: null }),
    }),
  };
});
import TodayPage from "@/app/(staff)/hoy/page";

describe("Hoy outage presentation", () => {
  it("shows unknown readiness/occupancy, incomplete collection and failed inbox instead of healthy empty states", async () => {
    const html = renderToStaticMarkup(
      await TodayPage({ searchParams: Promise.resolve({ vista: "mensajes" }) }),
    );
    expect(html).toContain("Cobros incompletos");
    expect(html).toContain("Preparación de habitaciones desconocida");
    expect(html).toContain("Estado de mensajes sin verificar");
    expect(html).toContain("Ocupación sin verificar");
    expect(html).not.toContain("Todos los mensajes están respondidos");
    expect(html).not.toContain("0 de 1 ocupadas");
    expect(html).not.toContain("Las habitaciones sucias no reciben huéspedes hoy");
  });
  it("can state a complete empty inbox after a successful exact-count read", async () => {
    state.inboxFails = false;
    state.financeFails = false;
    state.boardFails = false;
    state.mirrorFails = false;
    state.companion = false;
    const html = renderToStaticMarkup(
      await TodayPage({ searchParams: Promise.resolve({ vista: "mensajes" }) }),
    );
    expect(html).toContain("Todos los mensajes están respondidos");
    expect(html).not.toContain("Cobros incompletos");
  });
  it("does not show a clean room as verified ready when companion occupancy failed", async () => {
    state.inboxFails = false;
    state.financeFails = false;
    state.boardFails = false;
    state.mirrorFails = true;
    state.companion = true;
    const html = renderToStaticMarkup(
      await TodayPage({ searchParams: Promise.resolve({ vista: "llegadas" }) }),
    );
    expect(html).toContain("Ocupación sin verificar");
    expect(html).not.toContain(">Lista<");
    expect(html).toContain("Sin dato");
  });
  it("marks failed, missing, invalid, future or older-than-15-minute syncs stale", () => {
    const now = Date.parse("2026-11-07T12:00:00Z");
    expect(isMirrorStale("2026-11-07T11:50:00Z", true, now)).toBe(false);
    for (const date of [null, "invalid", "2026-11-07T11:00:00Z", "2026-11-08T12:00:00Z"])
      expect(isMirrorStale(date, true, now)).toBe(true);
    expect(isMirrorStale("2026-11-07T11:50:00Z", false, now)).toBe(true);
  });
});
