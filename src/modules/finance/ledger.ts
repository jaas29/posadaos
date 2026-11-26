// Pure ledger calculations over entries already read from the database. Every sum is exact
// BigInt arithmetic on one folio (one currency); nothing here converts between currencies.

export type EntryKind = "charge" | "tax" | "payment" | "refund" | "adjustment" | "reversal";

export interface LedgerEntry {
  id: string;
  kind: EntryKind;
  amountMinor: string;
  reversesEntryId: string | null;
  isDeposit: boolean;
}

/** Earned revenue (charges/taxes) is kept apart from cash movement (payments/refunds). */
export interface FolioTotals {
  chargesMinor: string;
  taxesMinor: string;
  adjustmentsMinor: string;
  /** Net received from the guest (positive number = money in). */
  paymentsMinor: string;
  depositsMinor: string;
  /** Net returned to the guest (positive number = money out). */
  refundsMinor: string;
  balanceMinor: string;
}

/**
 * Attributes each reversal to the kind it negates, so a reversed charge reduces charges and a
 * reversed payment reduces payments instead of appearing as an unexplained adjustment.
 */
export function folioTotals(entries: LedgerEntry[]): FolioTotals {
  const byId = new Map(entries.map((e) => [e.id, e]));
  let charges = 0n;
  let taxes = 0n;
  let adjustments = 0n;
  let payments = 0n;
  let deposits = 0n;
  let refunds = 0n;
  let balance = 0n;
  for (const entry of entries) {
    const amount = BigInt(entry.amountMinor);
    balance += amount;
    const original =
      entry.kind === "reversal" && entry.reversesEntryId ? byId.get(entry.reversesEntryId) : entry;
    const kind = original?.kind ?? "adjustment";
    if (kind === "charge") charges += amount;
    else if (kind === "tax") taxes += amount;
    else if (kind === "payment") {
      payments -= amount;
      if (original?.isDeposit) deposits -= amount;
    } else if (kind === "refund") refunds += amount;
    else adjustments += amount;
  }
  return {
    chargesMinor: charges.toString(),
    taxesMinor: taxes.toString(),
    adjustmentsMinor: adjustments.toString(),
    paymentsMinor: payments.toString(),
    depositsMinor: deposits.toString(),
    refundsMinor: refunds.toString(),
    balanceMinor: balance.toString(),
  };
}

export type BalanceState = "outstanding" | "settled" | "credit";

export function balanceState(balanceMinor: string): BalanceState {
  const value = BigInt(balanceMinor);
  return value > 0n ? "outstanding" : value < 0n ? "credit" : "settled";
}

/** Entries that can still be reversed: not a reversal and not already reversed. */
export function reversibleEntryIds(entries: LedgerEntry[]): Set<string> {
  const reversed = new Set(entries.map((e) => e.reversesEntryId).filter((v): v is string => !!v));
  return new Set(
    entries.filter((e) => e.kind !== "reversal" && !reversed.has(e.id)).map((e) => e.id),
  );
}

export const KIND_LABELS: Record<EntryKind, string> = {
  charge: "Cargo",
  tax: "Impuesto",
  payment: "Pago",
  refund: "Reembolso registrado",
  adjustment: "Ajuste",
  reversal: "Reversión",
};

export const METHOD_LABELS: Record<"cash" | "bank" | "external", string> = {
  cash: "Efectivo",
  bank: "Transferencia bancaria",
  external: "Externo (comprobante)",
};

export const BALANCE_LABELS: Record<BalanceState, string> = {
  outstanding: "Saldo pendiente",
  settled: "Saldado",
  credit: "Crédito a favor del huésped",
};
