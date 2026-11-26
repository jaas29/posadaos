import type { MessagingService } from "@/modules/messaging";
import { describe, expect, it, vi } from "vitest";
import {
  createCloudbedsService,
  readCloudbedsConfig,
  toMirrorRows,
  mirrorBalances,
} from "@/modules/cloudbeds";
import { parseCloudbedsJson, fetchReservations } from "@/modules/cloudbeds/client";
import { readInboxForDay } from "@/app/(staff)/hoy/_lib/inbox";
import type { Actor } from "@/contracts/access";
import type { AppSupabaseClient } from "@/platform/supabase/types";
import type { CloudbedsReservation } from "@/modules/cloudbeds/client";
import { parseLocalDate } from "@/contracts/dates";
const propertyId = "10000000-0000-4000-8000-000000000001";
const actor = {
  property: { id: propertyId, timezone: "America/Costa_Rica" },
  permissions: new Set(["integrations.manage", "reservations.view"]),
} as unknown as Actor;
const raw = (balance: unknown, currency?: string) =>
  ({
    reservationID: "fictional",
    status: "confirmed",
    dateModified: "2026-11-05T00:00:00Z",
    startDate: "2026-11-05",
    endDate: "2026-11-07",
    balance,
    currency,
  }) as CloudbedsReservation;
const live = {
  POSADA_CLOUDBEDS_MODE: "live",
  POSADA_CLOUDBEDS_API_KEY: "fictional",
  POSADA_CLOUDBEDS_PROPERTY_ID: propertyId,
  POSADA_CLOUDBEDS_MODIFIED_TIMEZONE: "UTC",
  POSADA_ENV_MODE: "staging",
};

describe("audit A demo and environment isolation", () => {
  it.each([
    { ...live, POSADA_DEMO_MODE: "1" },
    { ...live, POSADA_ENV_MODE: "unknown" },
    { ...live, POSADA_ENV_MODE: "local" },
    { ...live, POSADA_CLOUDBEDS_PROPERTY_ID: "" },
    { ...live, POSADA_CLOUDBEDS_MODIFIED_TIMEZONE: "" },
  ])("refuses invalid live configuration before database/network calls (%j)", async (env) => {
    const fetchImpl = vi.fn<typeof fetch>();
    const rpc = vi.fn();
    expect(readCloudbedsConfig(env).state).toBe("misconfigured");
    expect(
      (
        await createCloudbedsService({ rpc } as unknown as AppSupabaseClient, actor, env).sync({
          fetchImpl,
        })
      ).status,
    ).toBe("failed");
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();
  });
});
describe("audit A exact reservation-level money", () => {
  it.each([
    [null, "USD", null],
    [undefined, "USD", null],
    ["12.34", null, null],
    ["12.34", "CRC", null],
    ["12.34", "USD", "1234"],
    ["-12.34", "USD", "-1234"],
    ["90071992547409.91", "USD", "9007199254740991"],
    ["12.345", "KWD", "12345"],
    ["12.34", "JPY", null],
    ["12", "JPY", "12"],
    ["12.345", "USD", null],
    ["12", "ZZZ", null],
  ])("keeps %s with verified %s as %s", (balance, verified, expected) => {
    const sourceCurrency = verified === "CRC" ? "USD" : undefined;
    expect(toMirrorRows(raw(balance, sourceCurrency), verified)[0]?.balance_minor).toBe(expected);
  });
  it("preserves numeric JSON lexemes and ignores JSON-like text in guest content", () => {
    const value = parseCloudbedsJson(
      '{"balance":90071992547409.91,"guestName":"fictional \\"balance\\":123", "rooms":[{"adults":2}]}',
    ) as { balance: string; rooms: { adults: number }[] };
    expect(value.balance).toBe("90071992547409.91");
    expect(value.rooms[0]?.adults).toBe(2);
  });
  it("deduplicates multi-room balances, and conflicting/unknown evidence stays unknown", () => {
    const reservation = raw("75.10");
    reservation.rooms = [
      { subReservationID: "first", roomCheckOut: "2026-11-06" },
      { subReservationID: "later", roomCheckOut: "2026-11-08" },
    ];
    const rows = toMirrorRows(reservation, "USD");
    expect(mirrorBalances(rows).get("fictional")).toEqual({ amountMinor: "7510", currency: "USD" });
    expect(mirrorBalances([rows[1]!]).get("fictional")?.amountMinor).toBe("7510");
    expect(
      mirrorBalances([rows[0]!, { ...rows[1]!, balance_currency: null }]).get("fictional"),
    ).toBeNull();
  });
});
describe("audit A failed and partial reception reads", () => {
  it("does not convert mirror and status query failures to empty success", async () => {
    const query = {
      select: () => query,
      eq: () => query,
      lte: () => query,
      gte: () => Promise.resolve({ data: null, error: { code: "XX000" } }),
      order: () => query,
      limit: () => Promise.resolve({ data: null, error: { code: "XX000" } }),
    };
    const service = createCloudbedsService(
      {
        from: () => query,
        rpc: async () => ({ data: { mode: "posadaos", revision: 0 }, error: null }),
      } as unknown as AppSupabaseClient,
      actor,
      {},
    );
    expect(
      await service.listMirror(parseLocalDate("2026-11-05"), parseLocalDate("2026-11-06")),
    ).toMatchObject({ status: "retryable_failure" });
    expect(await service.getSyncStatus()).toMatchObject({ status: "retryable_failure" });
  });
  it("keeps inbox failures and partial states explicit, and uses the snapshot total", async () => {
    const failure = {
      status: "retryable_failure",
      code: "read_failed",
      message: "No se pudo leer mensajes.",
      correlationId: "fictional",
    } as const;
    expect(await readInboxForDay({ listThreadsAwaitingReplyPage: async () => failure })).toEqual(
      failure,
    );
    const listThreadsAwaitingReplyPage = vi.fn<MessagingService["listThreadsAwaitingReplyPage"]>(
      async () =>
        ({
          status: "ok",
          data: {
            threads: [],
            total: 123,
            completeness: "partial",
            limit: 50,
            offset: 0,
            hasMore: true,
          },
        }) as const,
    );
    expect(await readInboxForDay({ listThreadsAwaitingReplyPage })).toMatchObject({
      status: "ok",
      data: { total: 123, completeness: "partial" },
    });
    expect(listThreadsAwaitingReplyPage).toHaveBeenCalledWith({ limit: 50, offset: 0 });
  });
  it("rejects duplicate IDs across pages rather than skipping potentially changed rooms", async () => {
    const rows = Array.from({ length: 100 }, () => raw("0")).map((r, i) => ({
      ...r,
      reservationID: String(i),
    }));
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true, data: rows, total: 101 })),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true, data: [rows[0]], total: 101 })),
      );
    await expect(
      fetchReservations({
        baseUrl: "http://127.0.0.1",
        apiKey: "fictional",
        modifiedFrom: null,
        checkOutFrom: "2026-11-05",
        fetchImpl,
        sleep: async () => {},
      }),
    ).rejects.toMatchObject({ code: "bad_response" });
  });
});

describe("raw Cloudbeds fetch safeguard", () => {
  it.each([
    { ...live, POSADA_DEMO_MODE: "1" },
    { ...live, POSADA_ENV_MODE: "invalid" },
  ])("refuses bypassing the service guard (%j)", async (env) => {
    const fetchImpl = vi.fn<typeof fetch>();
    await expect(
      fetchReservations({
        baseUrl: "https://api.cloudbeds.com/api/v1.3",
        apiKey: "fictional",
        env,
        modifiedFrom: null,
        checkOutFrom: "2026-11-07",
        fetchImpl,
      }),
    ).rejects.toMatchObject({ code: "environment_blocked", requests: 0 });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
