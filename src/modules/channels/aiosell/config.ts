import { timingSafeEqual } from "node:crypto";
import { outboundProvidersDisabled } from "@/platform/demo-mode";

export const AIOSELL_PROVIDER = "aiosell";
export const AIOSELL_LABEL = "Aiosell · modo prueba (sandbox compartido)";
export const AIOSELL_BASE_URL = "https://live.aiosell.com/api/v2/cm";
export const AIOSELL_HOTEL = "sandbox-pms";
export const AIOSELL_PARTNER = "sample-pms";
export const AIOSELL_CURRENCY = "INR";
export const AIOSELL_WINDOW_DAYS = 7;

// Active IDs and occupancies verified through Get Property / Mapping Details.
export const AIOSELL_PRODUCTS = {
  executive: { "executive-s-ep": 1, "executive-d-ep": 2 },
  suite: { "suite-s-cp": 1, "suite-d-cp": 2 },
} as const;

export function sandboxOccupancy(room: string, rate: string): number | undefined {
  if (!Object.hasOwn(AIOSELL_PRODUCTS, room)) return undefined;
  const rates: Readonly<Record<string, number>> =
    AIOSELL_PRODUCTS[room as keyof typeof AIOSELL_PRODUCTS];
  return Object.hasOwn(rates, rate) ? rates[rate] : undefined;
}

export type AiosellRuntime = {
  state: "configured";
  mode: "sandbox";
  baseUrl: string;
  basicAuth: string;
  hotelCode: typeof AIOSELL_HOTEL;
  webhookSecret: string | null;
};

export type AiosellConfig = AiosellRuntime | { state: "unconfigured"; message: string };

function allowedBase(value: string) {
  // The sandbox and vendor UI share this host. Pin the API path and the sandbox hotel/partner too.
  return value === AIOSELL_BASE_URL || value === AIOSELL_BASE_URL + "/";
}

function basicPair(value: string) {
  return /^[^:\s\x00-\x1f\x7f]{1,200}:[^\r\n\x00-\x1f\x7f]{1,256}$/.test(value);
}

export function readAiosellConfig(
  env: Record<string, string | undefined> = process.env,
): AiosellConfig {
  const off = (message: string): AiosellConfig => ({ state: "unconfigured", message });
  if (outboundProvidersDisabled(env)) return off("Modo demostración: Aiosell está desactivado.");
  if (env.POSADA_AIOSELL_MODE !== "sandbox") return off("Aiosell requiere el modo «sandbox».");
  const baseUrl = env.POSADA_AIOSELL_BASE_URL || AIOSELL_BASE_URL;
  const basicAuth = env.POSADA_AIOSELL_BASIC_AUTH ?? "";
  if (
    !allowedBase(baseUrl) ||
    env.POSADA_AIOSELL_HOTEL_CODE !== AIOSELL_HOTEL ||
    !basicPair(basicAuth)
  ) {
    return off("Revise la URL, la cuenta y las credenciales del sandbox compartido de Aiosell.");
  }
  const secret = env.POSADA_AIOSELL_WEBHOOK_SECRET ?? "";
  return {
    state: "configured",
    mode: "sandbox",
    baseUrl: AIOSELL_BASE_URL,
    basicAuth,
    hotelCode: AIOSELL_HOTEL,
    webhookSecret:
      basicPair(secret) &&
      secret.slice(secret.indexOf(":") + 1).length >= 32 &&
      secret !== basicAuth
        ? secret
        : null,
  };
}

export function aiosellBasic(value: string) {
  return `Basic ${Buffer.from(value, "utf8").toString("base64")}`;
}

export function verifyAiosellAuth(header: string | null, secret: string) {
  if (!header || !/^Basic [A-Za-z0-9+/]+=*$/i.test(header)) return false;
  const supplied = Buffer.from(header.slice(6));
  const expected = Buffer.from(aiosellBasic(secret).slice(6));
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

export function assertAiosellSandbox(config: AiosellRuntime) {
  if (
    config.mode !== "sandbox" ||
    !allowedBase(config.baseUrl) ||
    config.hotelCode !== AIOSELL_HOTEL ||
    !basicPair(config.basicAuth)
  ) {
    throw new Error("Aiosell: configuración fuera del sandbox permitido.");
  }
}
