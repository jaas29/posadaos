import type { StoredMirrorRow } from "./index";

/** Reservation summary evidence, never ledger postings or payment instructions. */
export function mirrorBalances(rows: StoredMirrorRow[]) {
  const result = new Map<string, { amountMinor: string; currency: string } | null>();
  for (const row of rows) {
    const balance =
      row.balance_minor !== null && row.balance_currency !== null
        ? { amountMinor: row.balance_minor, currency: row.balance_currency }
        : null;
    if (!result.has(row.cloudbeds_id)) result.set(row.cloudbeds_id, balance);
    else {
      const previous = result.get(row.cloudbeds_id);
      if (
        !previous ||
        !balance ||
        previous.amountMinor !== balance.amountMinor ||
        previous.currency !== balance.currency
      )
        result.set(row.cloudbeds_id, null);
    }
  }
  return result;
}
