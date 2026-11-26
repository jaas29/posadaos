// P07 real-database checks through the public finance service (canonical RPCs), with
// fictional fixtures only. No payment provider is called anywhere in this suite.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { addDays } from "@/contracts/dates";
import type { OperationResult } from "@/contracts/result";
import { createFinanceService } from "@/modules/finance";
import { createStayService, type StayResult } from "@/modules/reservations";
import {
  adminDb,
  clearReservations,
  futureNight,
  newKey,
  signedIn,
  stay,
  TYPES,
  USERS,
} from "./helpers";

const db = adminDb();
type Session = Awaited<ReturnType<typeof signedIn>>;
let reception: Session;
let owner: Session;
let other: Session;
const fin = (s: Session) => createFinanceService(s.client, s.actor);

function ok<T>(result: OperationResult<T> | StayResult<T>): T {
  expect(result.status, JSON.stringify(result)).toBe("ok");
  if (result.status !== "ok") throw new Error(JSON.stringify(result));
  return result.data;
}

let offset = 0;
async function booking() {
  offset += 3;
  const arrival = futureNight(reception.actor, offset);
  const created = ok(
    await reception.service.createReservation({
      idempotencyKey: newKey("create"),
      source: "phone",
      guest: { fullName: "Huésped Ficticio Finanzas", email: "finanzas@example.test" },
      items: [stay(TYPES.standard, arrival, addDays(arrival, 2))],
    }),
  );
  return created.reservationId;
}

async function openFolio(s: Session, reservationId: string, currency = "USD") {
  return ok(await fin(s).openFolio({ idempotencyKey: newKey("open"), reservationId, currency }))
    .folioId;
}

const entry = (
  folioId: string,
  kind: "charge" | "tax" | "payment" | "refund" | "adjustment",
  amountMinor: string,
  extra: Record<string, unknown> = {},
) => ({
  idempotencyKey: newKey(kind),
  folioId,
  kind,
  amountMinor,
  currency: "USD",
  description: `Movimiento ficticio ${kind}`,
  reason: "Prueba P07",
  ...(kind === "payment" || kind === "refund" ? { paymentMethod: "cash" as const } : {}),
  ...extra,
});

beforeAll(async () => {
  reception = await signedIn(USERS.reception);
  owner = await signedIn(USERS.owner);
  other = await signedIn(USERS.otherReception);
});
beforeEach(async () => {
  await clearReservations(db);
  await db.query("truncate public.finance_requests, public.finance_import_summaries cascade");
});
afterAll(async () => {
  await db.end();
});

describe("per-stay folios and balances", () => {
  it("a new stay gets an empty folio; an unreadable summary is unknown, never zero", async () => {
    const id = await booking();
    const summary = ok(await fin(reception).getReservationFinancialSummary(id));
    expect(summary).toMatchObject({ reservationId: id, unreconciled: false });
    expect(summary.folios).toEqual([
      expect.objectContaining({ currency: "USD", balanceMinor: "0", revision: 1 }),
    ]);
    // A failed read (here: staff of another property) leaves checkout's balance unknown.
    const foreign = createStayService(reception.client, reception.actor, fin(other));
    expect(ok(await foreign.getStayStatus(id))).toMatchObject({
      folios: null,
      settlement: "unknown",
    });
    expect(
      ok(
        await createStayService(reception.client, reception.actor, fin(reception)).getStayStatus(
          id,
        ),
      ),
    ).toMatchObject({ settlement: "settled" });
  });

  it("reception posts charges, taxes, a deposit and a partial payment; balance is exact", async () => {
    const id = await booking();
    const folioId = await openFolio(reception, id);
    const f = fin(reception);
    ok(await f.postEntry(entry(folioId, "charge", "24000")));
    ok(await f.postEntry(entry(folioId, "tax", "3120")));
    ok(await f.postEntry(entry(folioId, "payment", "5000", { isDeposit: true })));
    const partial = ok(
      await f.postEntry(
        entry(folioId, "payment", "10000", {
          paymentMethod: "external",
          sourceReference: "COMPROBANTE-FICTICIO-1",
        }),
      ),
    );
    expect(partial.revision).toBe(5);

    const summary = ok(await f.getReservationFinancialSummary(id));
    expect(summary).toEqual({
      reservationId: id,
      folios: [{ folioId, currency: "USD", balanceMinor: "12120", revision: 5 }],
      unreconciled: false,
    });
    const view = ok(await f.getReservationFinance(id));
    const folio = view.folios[0]!;
    expect(folio.entries.map((e) => [e.kind, e.amountMinor, e.isDeposit])).toEqual([
      ["charge", "24000", false],
      ["tax", "3120", false],
      ["payment", "-5000", true],
      ["payment", "-10000", false],
    ]);
    for (const e of folio.entries) {
      expect(e.createdBy).toBe(reception.actor.userId);
      expect(e.reason).toBe("Prueba P07");
      expect(Date.parse(e.occurredAt)).not.toBeNaN();
    }
    expect(folio.entries[3]).toMatchObject({
      paymentMethod: "external",
      sourceReference: "COMPROBANTE-FICTICIO-1",
    });

    // P04 checkout reader sees an outstanding known balance.
    const stays = createStayService(reception.client, reception.actor, f);
    expect(ok(await stays.getStayStatus(id))).toMatchObject({ settlement: "outstanding" });

    // Overpayment becomes an explicit credit, not a hidden zero.
    ok(await f.postEntry(entry(folioId, "payment", "13120")));
    expect(ok(await f.getReservationFinancialSummary(id)).folios[0]!.balanceMinor).toBe("-1000");
    expect(ok(await stays.getStayStatus(id))).toMatchObject({ settlement: "credit" });

    const { rows } = await db.query(
      "select action, actor_id from public.audit_events where record_id = $1 order by id",
      [folioId],
    );
    expect(rows.map((r) => r.action)).toEqual([
      "finance.open",
      "finance.post",
      "finance.post",
      "finance.post",
      "finance.post",
      "finance.post",
    ]);
  });

  it("is idempotent per request key and rejects a reused key with different data", async () => {
    const id = await booking();
    const folioId = await openFolio(reception, id);
    const input = entry(folioId, "charge", "1500");
    const first = ok(await fin(reception).postEntry(input));
    expect(ok(await fin(reception).postEntry(input))).toMatchObject({
      entryId: first.entryId,
      replayed: true,
    });
    expect(await fin(reception).postEntry({ ...input, amountMinor: "1600" })).toMatchObject({
      status: "conflict",
      code: "idempotency_key_reused",
    });
    expect(ok(await fin(reception).getReservationFinance(id)).folios[0]!.entries).toHaveLength(1);
  });

  it("keeps amounts beyond Number.MAX_SAFE_INTEGER exact", async () => {
    const id = await booking();
    const folioId = await openFolio(owner, id);
    ok(await fin(owner).postEntry(entry(folioId, "charge", "9007199254740993")));
    ok(await fin(owner).postEntry(entry(folioId, "charge", "9223372036854775807")));
    expect(ok(await fin(owner).getReservationFinancialSummary(id)).folios[0]!.balanceMinor).toBe(
      "9232379236109516800",
    );
  });

  it("keeps one folio and balance per currency with no implicit conversion", async () => {
    const id = await booking();
    const usd = await openFolio(reception, id, "USD");
    const crc = await openFolio(reception, id, "CRC");
    expect(await openFolio(reception, id, "USD")).toBe(usd);
    ok(await fin(reception).postEntry(entry(usd, "charge", "10000")));
    ok(await fin(reception).postEntry({ ...entry(crc, "charge", "2500000"), currency: "CRC" }));
    expect(
      await fin(reception).postEntry({ ...entry(usd, "charge", "100"), currency: "CRC" }),
    ).toMatchObject({ status: "validation", code: "currency_mismatch" });
    expect(
      await fin(reception).openFolio({
        idempotencyKey: newKey("eur"),
        reservationId: id,
        currency: "EUR",
      }),
    ).toMatchObject({ status: "validation", code: "currency_not_configured" });
    const balances = ok(await fin(reception).getReservationFinancialSummary(id)).folios.map((f) => [
      f.currency,
      f.balanceMinor,
    ]);
    expect(balances.sort()).toEqual([
      ["CRC", "2500000"],
      ["USD", "10000"],
    ]);
  });
});

describe("corrections are reversals/adjustments, never edits", () => {
  it("owner reversal exactly negates the original, keeps it, and applies only once", async () => {
    const id = await booking();
    const folioId = await openFolio(reception, id);
    const charge = ok(await fin(reception).postEntry(entry(folioId, "charge", "7000")));
    const reversal = ok(
      await fin(owner).reverseEntry({
        idempotencyKey: newKey("rev"),
        folioId,
        entryId: charge.entryId!,
        reason: "Cargo duplicado por error",
      }),
    );
    const entries = ok(await fin(owner).getReservationFinance(id)).folios[0]!.entries;
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({ id: charge.entryId, kind: "charge", amountMinor: "7000" });
    expect(entries[1]).toMatchObject({
      id: reversal.entryId,
      kind: "reversal",
      amountMinor: "-7000",
      reversesEntryId: charge.entryId,
      reason: "Cargo duplicado por error",
      createdBy: owner.actor.userId,
    });
    expect(ok(await fin(owner).getReservationFinancialSummary(id)).folios[0]!.balanceMinor).toBe(
      "0",
    );

    expect(
      await fin(owner).reverseEntry({
        idempotencyKey: newKey("rev2"),
        folioId,
        entryId: charge.entryId!,
        reason: "Otra vez",
      }),
    ).toMatchObject({ status: "validation", code: "entry_already_reversed" });
    expect(
      await fin(owner).reverseEntry({
        idempotencyKey: newKey("rev3"),
        folioId,
        entryId: reversal.entryId!,
        reason: "Revertir la reversión",
      }),
    ).toMatchObject({ status: "validation", code: "reversal_of_reversal" });
    expect(
      await fin(owner).reverseEntry({
        idempotencyKey: newKey("rev4"),
        folioId,
        entryId: charge.entryId!,
        reason: " ",
      }),
    ).toMatchObject({ status: "validation", field: "reason" });
  });

  it("owner adjustments are signed by explicit direction", async () => {
    const id = await booking();
    const folioId = await openFolio(owner, id);
    ok(await fin(owner).postEntry(entry(folioId, "charge", "5000")));
    ok(await fin(owner).postEntry(entry(folioId, "adjustment", "500", { direction: "decrease" })));
    ok(await fin(owner).postEntry(entry(folioId, "refund", "200")));
    expect(ok(await fin(owner).getReservationFinancialSummary(id)).folios[0]!.balanceMinor).toBe(
      "4700",
    );
  });

  it("ledger rows cannot be updated or deleted, even by a superuser", async () => {
    const id = await booking();
    const folioId = await openFolio(reception, id);
    const charge = ok(await fin(reception).postEntry(entry(folioId, "charge", "100")));
    await expect(
      db.query("update public.financial_entries set amount_minor = 1 where id = $1", [
        charge.entryId,
      ]),
    ).rejects.toThrow(/financial_history_immutable/);
    await expect(
      db.query("delete from public.financial_entries where id = $1", [charge.entryId]),
    ).rejects.toThrow(/financial_history_immutable/);
    const direct = await reception.client
      .from("financial_entries")
      .update({ description: "editado" })
      .eq("id", charge.entryId!)
      .select();
    expect(direct.error ?? direct.data?.length === 0).toBeTruthy();
  });
});

describe("permission and property scoping (server-side)", () => {
  it("reception cannot reverse, adjust, refund or reconcile", async () => {
    const id = await booking();
    const folioId = await openFolio(reception, id);
    const charge = ok(await fin(reception).postEntry(entry(folioId, "charge", "4000")));
    const denied = { status: "denied", code: "permission_denied" };
    expect(
      await fin(reception).reverseEntry({
        idempotencyKey: newKey("rev"),
        folioId,
        entryId: charge.entryId!,
        reason: "Sin permiso",
      }),
    ).toMatchObject(denied);
    expect(
      await fin(reception).postEntry(entry(folioId, "adjustment", "10", { direction: "increase" })),
    ).toMatchObject(denied);
    expect(await fin(reception).postEntry(entry(folioId, "refund", "10"))).toMatchObject(denied);
    expect(
      await fin(reception).recordImportSummary({
        idempotencyKey: newKey("imp"),
        reservationId: id,
        source: "cloudbeds-xlsx",
        sourceReference: "FICT-DENIED",
        sourceStatus: "confirmed",
        reportedBalanceMinor: "100",
      }),
    ).toMatchObject(denied);
    expect(ok(await fin(reception).getReservationFinance(id)).folios[0]!.entries).toHaveLength(1);
  });

  it("staff of another property cannot read or write this property's folios", async () => {
    const id = await booking();
    const folioId = await openFolio(reception, id);
    // Scoped to the other property: the reservation does not exist there.
    expect((await fin(other).getReservationFinancialSummary(id)).status).toBe("not_found");
    expect((await fin(other).postEntry(entry(folioId, "charge", "100"))).status).toBe("not_found");
    // Calling the RPC directly against the foreign property id is denied.
    const { error } = await other.client.rpc("finance_mutate", {
      p_property_id: reception.actor.property.id,
      p_action: "post",
      p_idempotency_key: newKey("foreign"),
      p_payload: { folio_id: folioId, kind: "charge", amount_minor: "100", currency: "USD" },
    });
    expect(error?.code).toBe("PT403");
    const read = await other.client.from("financial_entries").select("id").eq("folio_id", folioId);
    expect(read.data ?? []).toHaveLength(0);
  });

  it("rejects raw JSON numbers and sign/kind mismatches at the database", async () => {
    const id = await booking();
    const folioId = await openFolio(owner, id);
    const call = (amount: unknown, kind = "charge") =>
      owner.client.rpc("finance_mutate", {
        p_property_id: owner.actor.property.id,
        p_action: "post",
        p_idempotency_key: newKey("raw"),
        p_payload: {
          folio_id: folioId,
          kind,
          amount_minor: amount as string,
          currency: "USD",
          description: "Ficticio",
          reason: "Prueba",
        },
      });
    expect((await call(100)).error?.details).toBe("amount_invalid");
    expect((await call("-100")).error?.details).toBe("amount_sign_invalid");
  });
});

describe("explicit import reconciliation (P04/P07 decision)", () => {
  async function evidence(
    reservationId: string,
    extra: { currency?: string | null; reportedBalanceMinor?: string | null; ref?: string } = {},
  ) {
    return ok(
      await fin(owner).recordImportSummary({
        idempotencyKey: newKey("imp"),
        reservationId,
        currency: extra.currency === undefined ? "USD" : extra.currency,
        source: "cloudbeds-xlsx",
        sourceReference: extra.ref ?? `FICT-${crypto.randomUUID().slice(0, 8)}`,
        sourceStatus: "checked_out",
        totalMinor: "50000",
        paidMinor: "20000",
        reportedBalanceMinor:
          extra.reportedBalanceMinor === undefined ? "-1500" : extra.reportedBalanceMinor,
      }),
    ).evidenceId;
  }
  const reconcile = (s: Session, summaryId: string, extra: Record<string, unknown> = {}) =>
    fin(s).reconcileImportSummary({
      summaryId,
      confirmedCurrency: "USD",
      openingAmountMinor: "-1500",
      reason: "Saldo revisado contra el reporte de origen",
      idempotencyKey: newKey("rec"),
      confirmReportedBalance: true,
      ...extra,
    } as Parameters<ReturnType<typeof fin>["reconcileImportSummary"]>[0]);

  it("recording evidence creates no ledger entry and blocks a settled reading", async () => {
    const id = await booking();
    const folioId = await openFolio(owner, id);
    await evidence(id);
    const summary = ok(await fin(owner).getReservationFinancialSummary(id));
    expect(summary.unreconciled).toBe(true);
    expect(summary.folios[0]).toMatchObject({ folioId, balanceMinor: "0" });
    const stays = createStayService(owner.client, owner.actor, fin(owner));
    expect(ok(await stays.getStayStatus(id))).toMatchObject({
      folios: null,
      settlement: "unknown",
    });
  });

  it("requires the exact reported balance and source currency, then posts one opening entry", async () => {
    const id = await booking();
    const summaryId = await evidence(id);
    expect(await reconcile(owner, summaryId, { openingAmountMinor: "35000" })).toMatchObject({
      status: "validation",
      code: "reported_balance_mismatch",
    });
    expect(await reconcile(owner, summaryId, { confirmedCurrency: "CRC" })).toMatchObject({
      status: "validation",
      code: "source_currency_mismatch",
    });
    expect(await reconcile(owner, summaryId, { reason: "" })).toMatchObject({
      status: "validation",
      field: "reason",
    });
    expect(await reconcile(owner, summaryId, { confirmReportedBalance: false })).toMatchObject({
      status: "validation",
      field: "confirmReportedBalance",
    });
    expect(await reconcile(reception, summaryId)).toMatchObject({
      status: "denied",
      code: "permission_denied",
    });

    const done = ok(await reconcile(owner, summaryId));
    expect(done).toMatchObject({ currency: "USD", openingAmountMinor: "-1500", replayed: false });
    expect(done.financialEntryId).not.toBeNull();
    const view = ok(await fin(owner).getReservationFinance(id));
    expect(view.summary.unreconciled).toBe(false);
    expect(view.folios[0]!.entries).toEqual([
      expect.objectContaining({
        id: done.financialEntryId,
        kind: "adjustment",
        amountMinor: "-1500",
        source: "import_opening",
        sourceReference: summaryId,
        createdBy: owner.actor.userId,
      }),
    ]);
    expect(view.importSummaries[0]!.reconciliation).toMatchObject({
      openingAmountMinor: "-1500",
      confirmedBy: owner.actor.userId,
      reason: "Saldo revisado contra el reporte de origen",
    });
    const stays = createStayService(owner.client, owner.actor, fin(owner));
    expect(ok(await stays.getStayStatus(id))).toMatchObject({ settlement: "credit" });
    expect(await reconcile(owner, summaryId)).toMatchObject({
      code: "import_summary_already_reconciled",
    });
  });

  it("missing reported balance, competing summaries and populated folios stay pending", async () => {
    const missing = await booking();
    const noBalance = await evidence(missing, { reportedBalanceMinor: null });
    expect(await reconcile(owner, noBalance)).toMatchObject({ code: "reported_balance_missing" });

    const competing = await booking();
    const a = await evidence(competing);
    await evidence(competing, { currency: null });
    expect(await reconcile(owner, a)).toMatchObject({
      code: "multiple_import_summaries_need_batch_reconciliation",
    });

    const populated = await booking();
    const folioId = await openFolio(owner, populated);
    ok(await fin(owner).postEntry(entry(folioId, "charge", "100")));
    const p = await evidence(populated);
    expect(await reconcile(owner, p)).toMatchObject({ code: "folio_has_existing_entries" });
    for (const id of [missing, competing, populated]) {
      expect(ok(await fin(owner).getReservationFinancialSummary(id)).unreconciled).toBe(true);
    }
  });

  it("an exact zero reconciles without a zero-valued ledger entry", async () => {
    const id = await booking();
    const summaryId = await evidence(id, { currency: null, reportedBalanceMinor: "0" });
    const done = ok(await reconcile(owner, summaryId, { openingAmountMinor: "0" }));
    expect(done.financialEntryId).toBeNull();
    const summary = ok(await fin(owner).getReservationFinancialSummary(id));
    expect(summary).toMatchObject({ unreconciled: false });
    expect(summary.folios).toEqual([
      expect.objectContaining({ currency: "USD", balanceMinor: "0" }),
    ]);
  });
});
