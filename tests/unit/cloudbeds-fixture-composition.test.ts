import { afterEach, describe, expect, it, vi } from "vitest";
import { addDays, localToday } from "@/contracts/dates";
import { FIXTURE_PLAN_ID } from "@/modules/rates";
const state = vi.hoisted(() => ({ mode: "cloudbeds", fail: false }));
const propertyId = "10000000-0000-4000-8000-000000000001";
const roomTypeId = "20000000-0000-4000-8000-000000000001";
vi.mock("server-only", () => ({}));
vi.mock("@/app/(staff)/staff-context", () => ({
  requireStaff: async () => ({
    actor: {
      userId: "fictional",
      permissions: new Set(["reservations.view", "rates.manage"]),
      property: {
        id: propertyId,
        isFixture: true,
        timezone: "America/Costa_Rica",
        defaultCurrency: "USD",
      },
    },
  }),
}));
vi.mock("@/modules/property", () => ({
  listRoomTypes: async () => [{ id: roomTypeId, name: "Fictional standard", maxOccupancy: 2 }],
}));
vi.mock("@/platform/supabase/server", () => ({
  createUserClient: async () => ({
    rpc: async () =>
      state.fail
        ? { error: { code: "XX000" } }
        : { data: { mode: state.mode, revision: 1 }, error: null },
  }),
}));
import { getRateContext } from "@/app/(staff)/tarifas/_lib/context";
afterEach(() => vi.unstubAllEnvs());
describe("fixture-selected application rate context", () => {
  it("allows configuration reads but denies companion quotes and failed authority reads", async () => {
    vi.stubEnv("POSADA_RATES_FIXTURE", "1");
    vi.stubEnv("POSADA_ENV_MODE", "local");
    state.mode = "cloudbeds";
    state.fail = false;
    const context = await getRateContext();
    expect(context.service.mode).toBe("fixture");
    expect((await context.service.listPlans()).status).toBe("ok");
    const today = localToday("America/Costa_Rica");
    const request = {
      ratePlanId: FIXTURE_PLAN_ID,
      roomTypeId,
      arrival: today,
      departure: addDays(today, 2),
      adults: 1,
      children: 0,
    };
    expect(await context.service.quote(request)).toMatchObject({
      status: "provider_pending",
      code: "cloudbeds_authoritative",
    });
    expect(await context.service.quoteMany([request])).toMatchObject({
      status: "provider_pending",
      code: "cloudbeds_authoritative",
    });
    state.fail = true;
    expect(await context.service.quote(request)).toMatchObject({ status: "retryable_failure" });
    state.fail = false;
    state.mode = "posadaos";
    expect((await context.service.quote(request)).status).toBe("ok");
  });
});
