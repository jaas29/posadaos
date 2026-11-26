import { describe, expect, it } from "vitest";
import { money } from "@/contracts/money";
import { formatMoney } from "@/app/(staff)/reservas/[id]/estadia/stay-format";
import { mapGuestStayError } from "@/modules/reservations/guest-stay-errors";
import { settlementOf } from "@/modules/reservations/stays";

const folio = (minor: string, currency = "USD") => ({
  folioId: crypto.randomUUID(),
  balance: money(minor, currency),
  revision: 1,
});
const pg = (code: string, message: string, details: string | null = null) => ({
  code,
  message,
  details: details ?? "",
  hint: "",
});

describe("settlement classification", () => {
  it("never mixes currencies or rounds: any owed folio is outstanding, any credit is credit", () => {
    expect(settlementOf([folio("0"), folio("0", "CRC")])).toBe("settled");
    expect(settlementOf([folio("-700"), folio("1", "CRC")])).toBe("outstanding");
    expect(settlementOf([folio("-700"), folio("0", "CRC")])).toBe("credit");
    expect(settlementOf([folio("90071992547409930")])).toBe("outstanding");
    expect(settlementOf([])).toBe("settled");
  });
});

describe("exact balance display", () => {
  it("formats minor units with BigInt and the currency's decimals", () => {
    expect(formatMoney(money("11300", "USD"))).toBe("USD 113,00");
    expect(formatMoney(money("-700", "USD"))).toBe("−USD 7,00");
    expect(formatMoney(money("9007199254740993", "USD"))).toBe("USD 90 071 992 547 409,93");
    expect(formatMoney(money("500", "JPY"))).toBe("JPY 500");
  });
});

describe("guest/stay error mapping", () => {
  it("returns specific Spanish outcomes for lifecycle rules", () => {
    expect(mapGuestStayError(pg("PT422", "validation_failed", "already_checked_in"))).toMatchObject(
      {
        status: "validation",
        code: "already_checked_in",
        message: expect.stringContaining("no se aplicó de nuevo"),
      },
    );
    expect(
      mapGuestStayError(pg("PT422", "validation_failed", "early_departure_unsupported")).message,
    ).toContain("salida anticipada");
    expect(mapGuestStayError(pg("PT403", "settlement_override_denied"))).toMatchObject({
      status: "denied",
      message: expect.stringContaining("propietario/a"),
    });
    expect(mapGuestStayError(pg("PT404", "guest_not_found"))).toMatchObject({
      status: "not_found",
    });
    expect(mapGuestStayError(pg("PT409", "stale_revision"))).toMatchObject({
      status: "conflict",
      code: "stale_revision",
    });
  });
});
