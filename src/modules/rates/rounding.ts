// Deterministic integer rounding for minor-unit arithmetic. No floating point.

const MINOR = /^(0|[1-9]\d*)$/;

/** Parses a non-negative minor-unit decimal string into bigint. */
export function parseNonNegativeMinor(value: string): bigint {
  if (!MINOR.test(value)) throw new RangeError(`Monto en unidades menores inválido: ${value}`);
  return BigInt(value);
}

/**
 * Rounds numerator/denominator to the nearest integer, ties away from zero ("half up"
 * for the non-negative amounts used in pricing). Both arguments must be non-negative
 * with a positive denominator.
 */
export function divRoundHalfUp(numerator: bigint, denominator: bigint): bigint {
  if (denominator <= 0n) throw new RangeError("El divisor debe ser positivo.");
  if (numerator < 0n) throw new RangeError("El monto no puede ser negativo.");
  return (numerator * 2n + denominator) / (denominator * 2n);
}

/** Percentage of an amount in basis points (1% = 100), rounded half up. */
export function percentOf(amount: bigint, basisPoints: number): bigint {
  return divRoundHalfUp(amount * BigInt(basisPoints), 10_000n);
}
