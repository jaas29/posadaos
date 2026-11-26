import { afterEach, describe, expect, it, vi } from "vitest";
import { channelAvailability, resolveChannelSender, unavailableMessage } from "@/modules/messaging";
import { DEMO_BANNER_TEXT, isDemoMode, outboundProvidersDisabled } from "@/platform/demo-mode";

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("demo mode flag", () => {
  it("is enabled only by POSADA_DEMO_MODE=1", () => {
    expect(isDemoMode({})).toBe(false);
    expect(isDemoMode({ POSADA_DEMO_MODE: "0" })).toBe(false);
    expect(isDemoMode({ POSADA_DEMO_MODE: "true" })).toBe(false);
    expect(isDemoMode({ POSADA_DEMO_MODE: "1" })).toBe(true);
    expect(outboundProvidersDisabled({ POSADA_DEMO_MODE: "1" })).toBe(true);
  });

  it("uses the agreed Spanish banner text", () => {
    expect(DEMO_BANNER_TEXT).toBe("DEMO — datos ficticios");
  });

  it("disables every outbound channel and explains why in Spanish", () => {
    vi.stubEnv("POSADA_DEMO_MODE", "1");
    for (const channel of ["email", "whatsapp", "booking", "expedia"] as const) {
      expect(resolveChannelSender(channel)).toBeNull();
      expect(channelAvailability(channel).state).toBe("unavailable");
      expect(unavailableMessage(channel)).toMatch(/^Modo demostración: .* está desactivado/);
    }
  });

  it("keeps the ordinary unavailable message outside demo mode", () => {
    vi.stubEnv("POSADA_DEMO_MODE", "");
    expect(unavailableMessage("email")).toBe(
      "Correo electrónico no está conectado en esta instalación. El mensaje no se envió; el borrador se conserva.",
    );
  });
});
