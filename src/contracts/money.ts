// Money is integer minor units plus an explicit ISO 4217 currency. Amounts cross JSON
// boundaries as decimal strings so values beyond Number.MAX_SAFE_INTEGER stay exact.

export type CurrencyCode = string & { readonly __currency: true };

export interface Money {
  amountMinor: string;
  currency: CurrencyCode;
}

const CURRENCY = /^[A-Z]{3}$/;
const MINOR = /^-?(0|[1-9]\d*)$/;

export function parseCurrency(value: string): CurrencyCode {
  if (!CURRENCY.test(value)) throw new RangeError(`Moneda inválida: ${value}`);
  return value as CurrencyCode;
}

export function money(amountMinor: bigint | string, currency: string): Money {
  const text = typeof amountMinor === "bigint" ? amountMinor.toString() : amountMinor;
  if (!MINOR.test(text)) throw new RangeError(`Monto en unidades menores inválido: ${text}`);
  return { amountMinor: text, currency: parseCurrency(currency) };
}

export function toMinor(value: Money): bigint {
  return BigInt(value.amountMinor);
}

export function addMoney(a: Money, b: Money): Money {
  if (a.currency !== b.currency) {
    throw new RangeError(
      `No se pueden sumar ${a.currency} y ${b.currency} sin conversión explícita`,
    );
  }
  return money(toMinor(a) + toMinor(b), a.currency);
}
